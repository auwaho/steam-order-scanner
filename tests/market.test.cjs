const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

function loadMarketData(fetch) {
    const context = vm.createContext({
        URL,
        AbortController,
        location: { origin: 'https://steamcommunity.com' },
        fetch
    })
    const filename = path.join(__dirname, '../SORS/site/market/account-market-data.js')
    vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename })
    return context.SORSAccountMarketData
}

function jsonResponse(data, status = 200) {
    return { ok: status >= 200 && status < 300, status, json: async () => data }
}

function buyOrder(id, currency = 18) {
    return {
        buy_orderid: id,
        appid: 730,
        hash_name: 'Example item',
        price: '4000',
        wallet_currency: currency,
        quantity: '1',
        quantity_remaining: '1'
    }
}

function buyOrdersPage(records, total, more = false) {
    return { data: { eResult: 1, cTotalBuyOrders: total, bMore: more, rgBuyOrders: records } }
}

function buyOrders(currency) {
    return buyOrdersPage([{ order: buyOrder('9007199254741999', currency) }], 1)
}

function assertBuyOrdersRequest(url, options, start = 0, count = 100) {
    assert.equal(url.pathname, '/market/actions')
    assert.equal(url.searchParams.get('q'), 'QueryMyBuyOrders')
    assert.deepEqual(JSON.parse(url.searchParams.get('qp')), [start, count, true])
    assert.equal(options.headers['x-valve-request-type'], 'queryAction')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.redirect, 'error')
}

function isFirstBuyOrdersRequest(url, options) {
    if (url.searchParams.get('q') !== 'QueryMyBuyOrders') return false
    assertBuyOrdersRequest(url, options)
    return true
}

function wallet(currency) {
    return {
        data: {
            success: true,
            wallet_info: {
                wallet_currency: currency,
                wallet_market_minimum: 1,
                wallet_currency_increment: 1
            }
        }
    }
}

function assertWalletRequest(url, options) {
    assert.equal(url.pathname, '/market/actions')
    assert.equal(url.searchParams.get('q'), 'QueryUserBillingInfo')
    assert.deepEqual(JSON.parse(url.searchParams.get('qp')), [])
    assert.equal(options.headers['x-valve-request-type'], 'queryAction')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.redirect, 'error')
}

test('pagination advances by returned rows and preserves exact IDs and variant metadata', async () => {
    const records = Array.from({ length: 58 }, (_, index) => ({
        order: buyOrder(String(9007199254741999n + BigInt(index))),
        description: {
            commodity: '0',
            market_bucket_group_id: 'G183C20990B3004',
            market_hash_name: 'M4A1-S | Electrum (Field-Tested)',
            tags: [{ category: 'Exterior', internal_name: 'WearCategory2' }]
        }
    }))
    const starts = []
    let walletRequests = 0
    const market = loadMarketData(async (url, options) => {
        if (url.searchParams.get('q') === 'QueryMyBuyOrders') {
            const start = starts.length ? 40 : 0
            assertBuyOrdersRequest(url, options, start, starts.length ? 25 : 100)
            starts.push(start)
            const page = records.slice(start, start ? records.length : 40)
            return jsonResponse(buyOrdersPage(page, records.length, start === 0))
        }
        assertWalletRequest(url, options)
        assert.deepEqual(starts, [0, 40])
        walletRequests++
        return jsonResponse(wallet(18))
    })

    const result = await market.getBuyOrders()
    assert.equal(result.total, records.length)
    assert.deepEqual(Array.from(result.orders, order => order.buy_orderid),
        records.map(({ order }) => order.buy_orderid))
    assert.equal(result.orders[0].price, 4000)
    assert.equal(result.orders[0].quantity_remaining, 1)
    assert.deepEqual(JSON.parse(JSON.stringify(result.orders[0].description)), {
        ...records[0].description, commodity: false
    })
    assert.equal(walletRequests, 1)
    assert.equal(result.warning, null)
})

test('an empty complete account does not request wallet settings', async () => {
    let requests = 0
    const market = loadMarketData(async (url, options) => {
        assertBuyOrdersRequest(url, options)
        requests++
        return jsonResponse(buyOrdersPage([], 0))
    })

    const result = await market.getBuyOrders()
    assert.equal(result.orders.length, 0)
    assert.equal(result.total, 0)
    assert.equal(result.wallet, null)
    assert.equal(result.warning, null)
    assert.equal(requests, 1)
})

test('current buy-order pages use the reported total and advance by returned rows', async () => {
    let listRequests = 0
    const records = Array.from({ length: 53 }, (_, index) => ({ order: buyOrder(String(index + 1)) }))
    const market = loadMarketData(async (url, options) => {
        if (url.searchParams.get('q') === 'QueryMyBuyOrders') {
            const start = listRequests++ === 0 ? 0 : 40
            assertBuyOrdersRequest(url, options, start, 100)
            return jsonResponse({ data: {
                eResult: 1, cTotal: records.length, rgItems: records.slice(start, start ? records.length : 40)
            } })
        }
        assertWalletRequest(url, options)
        return jsonResponse(wallet(18))
    })

    const result = await market.getBuyOrders()
    assert.equal(listRequests, 2)
    assert.equal(result.total, records.length)
    assert.equal(result.orders.at(-1).buy_orderid, '53')
    assert.equal(result.warning, null)
})

test('duplicate rows are scanned once and pagination advances by every returned row', async () => {
    const old = buyOrder('9007199254741999')
    const second = buyOrder('9007199254742000')
    const third = buyOrder('9007199254742001')
    let listRequests = 0
    let walletRequests = 0
    const market = loadMarketData(async (url, options) => {
        if (url.searchParams.get('q') === 'QueryMyBuyOrders') {
            listRequests++
            if (listRequests === 1) {
                assertBuyOrdersRequest(url, options)
                return jsonResponse(buyOrdersPage([{ order: old }], 4, true))
            }
            if (listRequests === 2) {
                assertBuyOrdersRequest(url, options, 1, 25)
                return jsonResponse(buyOrdersPage([{ order: old }, { order: second }], 4, true))
            }
            assert.equal(listRequests, 3)
            assertBuyOrdersRequest(url, options, 3, 25)
            return jsonResponse(buyOrdersPage([{ order: third }], 4))
        }
        assertWalletRequest(url, options)
        walletRequests++
        return jsonResponse(wallet(18))
    })

    const result = await market.getBuyOrders()
    assert.equal(result.total, 3)
    assert.deepEqual(Array.from(result.orders, order => order.buy_orderid),
        [old.buy_orderid, second.buy_orderid, third.buy_orderid])
    assert.equal(result.warning, 'Loaded 3 buy orders. Steam reported 4.')
    assert.equal(listRequests, 3)
    assert.equal(walletRequests, 1)
})

for (const [name, page, total, warning] of [
    ['early completion', buyOrdersPage([{ order: buyOrder('1') }], 2), 1,
        'Loaded 1 buy order. Steam reported 2.'],
    ['empty continuation', buyOrdersPage([], 1, true), 0,
        'Loaded 0 buy orders. Steam reported 1.']
]) {
    test('valid loaded orders are returned with a warning after ' + name, async () => {
        let listRequests = 0
        let walletRequests = 0
        const market = loadMarketData(async (url, options) => {
            if (isFirstBuyOrdersRequest(url, options)) {
                listRequests++
                return jsonResponse(page)
            }
            assertWalletRequest(url, options)
            walletRequests++
            return jsonResponse(wallet(18))
        })

        const result = await market.getBuyOrders()
        assert.equal(result.total, total)
        assert.equal(result.orders.length, total)
        assert.equal(result.warning, warning)
        assert.equal(listRequests, 1)
        assert.equal(walletRequests, total ? 1 : 0)
    })
}

test('pagination follows Steam’s continuation even after the reported total is reached', async () => {
    let listRequests = 0
    const market = loadMarketData(async (url, options) => {
        if (url.searchParams.get('q') === 'QueryMyBuyOrders') {
            assertBuyOrdersRequest(url, options, listRequests, listRequests ? 25 : 100)
            listRequests++
            return jsonResponse(buyOrdersPage([{ order: buyOrder(String(listRequests)) }], 1, listRequests === 1))
        }
        assertWalletRequest(url, options)
        return jsonResponse(wallet(18))
    })

    const result = await market.getBuyOrders()
    assert.equal(result.orders.length, 2)
    assert.equal(result.warning, 'Loaded 2 buy orders. Steam reported 1.')
    assert.equal(listRequests, 2)
})

test('a continuation with no new orders stops loading and returns its unique partial list', async () => {
    let listRequests = 0
    const market = loadMarketData(async (url, options) => {
        if (url.searchParams.get('q') === 'QueryMyBuyOrders') {
            assertBuyOrdersRequest(url, options, listRequests, listRequests ? 25 : 100)
            listRequests++
            assert.ok(listRequests <= 2)
            return jsonResponse(buyOrdersPage([{ order: buyOrder('1') }], 3, true))
        }
        assertWalletRequest(url, options)
        return jsonResponse(wallet(18))
    })

    const result = await market.getBuyOrders()
    assert.equal(result.orders.length, 1)
    assert.equal(result.warning, 'Loaded 1 buy order. Steam reported 3.')
    assert.equal(listRequests, 2)
})

for (const [name, response] of [
    ['HTTP 429', jsonResponse({}, 429)],
    ['failed action', jsonResponse({ data: { eResult: 21, bMore: false, cTotalBuyOrders: 0, rgBuyOrders: [] } })],
    ['missing list data', jsonResponse({ data: { eResult: 1 } })]
]) {
    test('list failures stop loading without an immediate restart: ' + name, async () => {
        let requests = 0
        const market = loadMarketData(async (url, options) => {
            assertBuyOrdersRequest(url, options)
            requests++
            return response
        })

        await assert.rejects(market.getBuyOrders())
        assert.equal(requests, 1)
    })
}

test('a failed later request remains an error after a valid first page', async () => {
    let requests = 0
    const market = loadMarketData(async (url, options) => {
        assertBuyOrdersRequest(url, options, requests, requests ? 25 : 100)
        requests++
        return requests === 1
            ? jsonResponse(buyOrdersPage([{ order: buyOrder('1') }], 2, true))
            : jsonResponse({}, 429)
    })

    await assert.rejects(market.getBuyOrders(), error => error.status === 429)
    assert.equal(requests, 2)
})

test('stopping after a page prevents further list and wallet requests', async () => {
    const controller = new AbortController()
    const stopped = new Error('The scan was stopped.')
    let requests = 0
    const market = loadMarketData(async (url, options) => {
        assertBuyOrdersRequest(url, options)
        assert.equal(options.signal, controller.signal)
        requests++
        controller.abort(stopped)
        return jsonResponse(buyOrdersPage([{ order: buyOrder('1') }], 2, true))
    })

    await assert.rejects(market.getBuyOrders(controller.signal), error => error === stopped)
    assert.equal(requests, 1)
})

test('a new account read refreshes the wallet after an account currency change', async () => {
    let currency = 1
    let walletRequests = 0
    const market = loadMarketData(async (url, options) => {
        assert.equal(options.cache, 'no-store')
        if (isFirstBuyOrdersRequest(url, options)) return jsonResponse(buyOrders(currency))
        assertWalletRequest(url, options)
        walletRequests++
        return jsonResponse(wallet(currency))
    })

    const originalAccount = await market.getBuyOrders()
    currency = 18
    const changedAccount = await market.getBuyOrders()

    assert.equal(originalAccount.wallet.wallet_currency, 1)
    assert.equal(changedAccount.wallet.wallet_currency, 18)
    assert.equal(changedAccount.orders[0].wallet_currency, 18)
    assert.equal(changedAccount.orders[0].buy_orderid, '9007199254741999')
    assert.equal(walletRequests, 2)
})

test('opening Buy Orders and starting a scan share a pending wallet request', { timeout: 2000 }, async () => {
    let finishWallet
    let announceWallet
    let walletRequests = 0
    const walletStarted = new Promise((resolve) => { announceWallet = resolve })
    const walletResponse = new Promise((resolve) => { finishWallet = resolve })
    const market = loadMarketData(async (url, options) => {
        if (isFirstBuyOrdersRequest(url, options)) return jsonResponse(buyOrders(18))
        assertWalletRequest(url, options)
        walletRequests++
        announceWallet()
        return walletResponse
    })

    const pageWallet = market.getMarketWallet()
    const scanAccount = market.getBuyOrders()
    await walletStarted
    await new Promise(setImmediate)
    assert.equal(walletRequests, 1)

    finishWallet(jsonResponse(wallet(18)))
    const [page, account] = await Promise.all([pageWallet, scanAccount])
    assert.equal(page.wallet_currency, 18)
    assert.equal(page, account.wallet)

    await market.getBuyOrders()
    assert.equal(walletRequests, 2)
})

test('row and scanner fee lookups share an app and currency request', async () => {
    const requests = []
    const market = loadMarketData(async (url, options) => {
        assert.equal(url.searchParams.get('q'), 'QueryFeeStructure')
        assert.equal(options.headers['x-valve-request-type'], 'queryAction')
        const [appId, currency] = JSON.parse(url.searchParams.get('qp'))
        requests.push([appId, currency])
        const fee = { ecurrency: currency, fee_rate: 0.05, fee_cap: 0 }
        return jsonResponse({ data: { steam_fee: fee, publisher_fee: fee } })
    })

    const context = { wallet_currency: 18, floor: 1, increment: 1 }
    const [row, scan] = await Promise.all([
        market.getFeeCalculator(730, context), market.getFeeCalculator(730, { ...context })
    ])
    assert.equal(row, scan)
    await market.getFeeCalculator(730, { ...context, wallet_currency: 1 })
    assert.deepEqual(requests, [[730, 18], [730, 1]])
})

test('a failed wallet response can recover on the next account read', async () => {
    let walletRequests = 0
    const market = loadMarketData(async (url, options) => {
        if (isFirstBuyOrdersRequest(url, options)) return jsonResponse(buyOrders(18))
        assertWalletRequest(url, options)
        walletRequests++
        return walletRequests === 1 ? jsonResponse({}, 429) : jsonResponse(wallet(18))
    })

    assert.equal((await market.getBuyOrders()).wallet, null)
    assert.equal((await market.getBuyOrders()).wallet.wallet_currency, 18)
    assert.equal(walletRequests, 2)
})

for (const invalid of [
    { success: false, wallet_info: { wallet_currency: 18 } },
    { success: true },
    { success: true, wallet_info: { wallet_currency: 0 } }
]) {
    test('an unsuccessful or incomplete billing action cannot supply wallet settings: ' + JSON.stringify(invalid), async () => {
        let walletRequests = 0
        const market = loadMarketData(async (url, options) => {
            if (isFirstBuyOrdersRequest(url, options)) return jsonResponse(buyOrders(18))
            assertWalletRequest(url, options)
            walletRequests++
            return walletRequests === 1 ? jsonResponse({ data: invalid }) : jsonResponse(wallet(18))
        })

        assert.equal((await market.getBuyOrders()).wallet, null)
        assert.equal((await market.getBuyOrders()).wallet.wallet_currency, 18)
    })
}

test('billing action preserves non-default currency rounding settings', async () => {
    const market = loadMarketData(async (url, options) => {
        if (isFirstBuyOrdersRequest(url, options)) return jsonResponse(buyOrders(18))
        assertWalletRequest(url, options)
        const response = wallet(18)
        response.data.wallet_info.wallet_market_minimum = '300'
        response.data.wallet_info.wallet_currency_increment = '100'
        return jsonResponse(response)
    })

    const result = await market.getBuyOrders()
    assert.equal(result.wallet.floor, 300)
    assert.equal(result.wallet.increment, 100)
})

test('cancellation forwards its abort signal and preserves the exact order ID', async () => {
    const controller = new AbortController()
    let requests = 0
    const market = loadMarketData(async (url, options) => {
        requests++
        assert.equal(url, '/market/actions')
        assert.equal(options.method, 'POST')
        assert.equal(options.signal, controller.signal)
        assert.equal(options.headers['x-valve-request-type'], 'mutationAction')
        assert.deepEqual(JSON.parse(options.body), {
            m: 'CancelBuyOrder',
            mp: ['9007199254741999']
        })
        return jsonResponse({ data: 1 })
    })

    await market.cancelBuyOrder('9007199254741999', controller.signal)
    assert.equal(requests, 1)
})

test('an already aborted cancellation sends no POST', async () => {
    const controller = new AbortController()
    const stopped = new Error('The scan was stopped.')
    controller.abort(stopped)
    let requests = 0
    const market = loadMarketData(async () => {
        requests++
        return jsonResponse({ data: 1 })
    })

    await assert.rejects(market.cancelBuyOrder('9007199254741999', controller.signal),
        (error) => error === stopped)
    assert.equal(requests, 0)
})

test('the shared formatter uses Steam currency separators and whole-unit display', () => {
    const filename = path.join(__dirname, '../SORS/site/market/steam-currency.js')
    const context = vm.createContext({})
    vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename })

    assert.equal(context.formatSteamMoney(1174043, 1), '$11,740.43')
    assert.equal(context.formatSteamMoney(4000, 18), '40₴')
    assert.equal(context.formatSteamMoney(123456, 3), '1 234,56€')
    assert.equal(context.formatSteamMoney(123400, 8), '¥ 1,234')
    assert.equal(context.formatSteamMoney(12345, 8), '¥ 123.45')
})
