const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

const enhancement = 'data-sors-buy-enhancement'
const wallet = { wallet_currency: 1, floor: 1, increment: 1 }
const calculator = { buyPriceFor: price => price + 15 }

function fixture(options = {}) {
    function element(tag, column = '') {
        const node = {
            nodeType: 1, tagName: tag.toUpperCase(), childNodes: [], attributes: new Map(),
            style: { getPropertyValue: () => column },
            get children() { return this.childNodes.filter(child => child.nodeType === 1) },
            get firstElementChild() { return this.children[0] },
            get textContent() { return this.childNodes.map(child => child.textContent).join('') },
            set textContent(value) { this.childNodes = [{ nodeType: 3, textContent: value, parentElement: this }] },
            append(...children) {
                for (let child of children) {
                    if (typeof child === 'string') child = { nodeType: 3, textContent: child }
                    child.parentElement = this
                    this.childNodes.push(child)
                }
            },
            after(child) {
                const siblings = this.parentElement.childNodes
                child.parentElement = this.parentElement
                siblings.splice(siblings.indexOf(this) + 1, 0, child)
            },
            remove() {
                if (!this.parentElement) return
                const siblings = this.parentElement.childNodes
                siblings.splice(siblings.indexOf(this), 1)
                this.parentElement = null
            },
            hasAttribute(key) { return this.attributes.has(key) },
            getAttribute(key) { return this.attributes.get(key) ?? null },
            setAttribute(key, value) { this.attributes.set(key, value) },
            removeAttribute(key) { this.attributes.delete(key) },
            getClientRects() { return this.parentElement && !this.hidden ? [1] : [] },
            matches(selector) {
                if (selector === 'button:disabled') return this.tagName === 'BUTTON' && this.disabled
                if (selector === 'button') return this.tagName === 'BUTTON'
                if (selector.includes(enhancement)) return this.getAttribute(enhancement) === 'breakeven'
                return false
            },
            closest(selector) {
                for (let target = this; target; target = target.parentElement) {
                    if (selector.includes('--grid-column') && target.column) return target
                    if (selector.includes(enhancement) && (target.hasAttribute(enhancement) || target.id === 'sors-scan-panel')) return target
                }
                return null
            },
            querySelector(selector) {
                if (selector.startsWith(':scope')) return this.children.find(child => child.matches(selector)) ?? null
                return descendants(this).find(child => selector.includes('/market/listings/') ?
                    child.tagName === 'A' && child.href.includes('/market/listings/') : child.matches(selector)) ?? null
            }
        }
        node.column = column
        return node
    }
    function descendants(node) { return node.children.flatMap(child => [child, ...descendants(child)]) }
    const body = element('body')
    function row(appId = 570, price = '$1.00', narrow = false) {
        const order = element('div')
        const name = element('div', 'nameblock')
        const link = element('a')
        link.href = `https://steamcommunity.com/market/listings/${appId}/Example`
        name.append(link)
        const bid = element('div', 'bid')
        const nativePrice = element('span')
        nativePrice.textContent = price
        bid.append(nativePrice)
        const quantity = element('div', 'quantity')
        const amount = element('span')
        amount.textContent = '0 / 1'
        quantity.append(amount)
        const modify = element('div', 'modify')
        const button = element('button')
        modify.append(button)
        if (narrow) {
            const grouped = element('div', 'quantity')
            grouped.append(bid, quantity)
            order.append(name, grouped, modify)
        } else order.append(name, bid, quantity, modify)
        body.append(order)
        return { order, name, bid, nativePrice, quantity, button }
    }
    const requests = { lists: 0, wallets: [], fees: [] }
    const observers = []
    const frames = new Map()
    let panelDisposals = 0
    const context = vm.createContext({
        URL, AbortController, location: new URL('https://steamcommunity.com/market/buyorders'),
        document: { body, createElement: element, querySelectorAll: selector => descendants(body).filter(node =>
            selector.includes('nameblock') ? node.column === 'nameblock' : node.matches(selector)) },
        SORSScanPanel: { mount: () => () => { panelDisposals++ } },
        SORSAccountMarketData: {
            getBuyOrders: async () => { requests.lists++; throw new Error('Annotations must not read the order list') },
            getMarketWallet: async signal => {
                requests.wallets.push(signal)
                return options.getWallet ? options.getWallet(signal) : wallet
            },
            getFeeCalculator: async (appId, sourceWallet, signal) => {
                requests.fees.push({ appId, wallet: sourceWallet, signal })
                return options.getFees ? options.getFees(appId, sourceWallet, signal) : calculator
            }
        },
        // Parsing and fee arithmetic have their own tests. This fixture supplies known row values.
        parseSteamMarketBid: (text, currency, orderCurrency = currency) => currency === orderCurrency ?
            ({ '$1.00': 100, '$2.00': 200, '$3.00': 300 })[text] ?? null : null,
        formatSteamMoney: value => '$' + (value / 100).toFixed(2),
        MutationObserver: class {
            constructor(callback) { this.callback = callback; observers.push(this) }
            observe() {}
            disconnect() { this.disconnected = true }
        },
        requestAnimationFrame: callback => { const id = Symbol(); frames.set(id, callback); return id },
        cancelAnimationFrame: id => frames.delete(id)
    })
    const filename = path.join(__dirname, '../SORS/site/market/buy-orders.js')
    vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename })
    function notify(records = [{ type: 'childList', target: body, addedNodes: body.children, removedNodes: [] }]) {
        observers.at(-1).callback(records)
    }
    async function settle() {
        for (let pass = 0; pass < 5; pass++) {
            await new Promise(setImmediate)
            for (const [id, callback] of [...frames]) { frames.delete(id); callback() }
        }
    }
    return { body, row, requests, observers, frames, api: context.SORSBuyOrders, notify, settle,
        annotations: () => descendants(body).filter(node => node.getAttribute(enhancement) === 'breakeven'),
        get panelDisposals() { return panelDisposals } }
}

test('empty Buy Orders stays idle; visible desktop and mobile bids annotate before any scan', async () => {
    const f = fixture()
    const dispose = f.api.refresh()
    await f.settle()
    assert.equal(f.requests.wallets.length, 0)
    assert.equal(f.requests.fees.length, 0)
    const desktop = f.row()
    const mobile = f.row(570, '$2.00', true)
    f.notify()
    await f.settle()
    assert.equal(f.requests.wallets.length, 1)
    assert.deepEqual(f.requests.fees.map(request => request.appId), [570])
    assert.deepEqual(f.annotations().map(node => node.textContent), ['($1.15)', '($2.15)'])
    assert.equal(desktop.nativePrice.textContent, '$1.00')
    assert.equal(mobile.nativePrice.textContent, '$2.00')
    assert.equal(f.requests.lists, 0)
    dispose()
})

test('pagination, new games and native price changes reuse wallet and per-app fee reads', async () => {
    const f = fixture()
    const first = f.row()
    const dispose = f.api.refresh()
    await f.settle()
    first.order.remove()
    const next = f.row(570, '$2.00')
    f.row(730, '$3.00')
    f.notify()
    await f.settle()
    assert.equal(f.requests.wallets.length, 1)
    assert.deepEqual(f.requests.fees.map(request => request.appId), [570, 730])
    assert.deepEqual(f.annotations().map(node => node.textContent), ['($2.15)', '($3.15)'])
    next.nativePrice.textContent = '$1.00'
    f.notify([{ type: 'characterData', target: next.nativePrice.childNodes[0] }])
    await f.settle()
    assert.deepEqual(f.annotations().map(node => node.textContent), ['($1.15)', '($3.15)'])
    assert.equal(f.requests.wallets.length, 1)
    assert.equal(f.requests.fees.length, 2)
    assert.equal(f.requests.lists, 0)
    dispose()
})

test('native disable and cancellation never request the account order list', async () => {
    const f = fixture()
    const native = f.row()
    const dispose = f.api.refresh()
    await f.settle()
    native.button.disabled = true
    f.notify([{ type: 'attributes', attributeName: 'disabled', target: native.button }])
    await f.settle()
    native.order.remove()
    f.notify([{ type: 'childList', target: f.body, addedNodes: [], removedNodes: [native.order] }])
    await f.settle()
    assert.equal(f.annotations().length, 0)
    assert.equal(f.requests.lists, 0)
    assert.equal(f.requests.wallets.length, 1)
    assert.equal(f.requests.fees.length, 1)
    dispose()
})

test('a scanner snapshot and fee result are reused, and its exact cancelled order loses its annotation', async () => {
    const f = fixture()
    f.row()
    const dispose = f.api.refresh()
    f.api.setScanData({ wallet, orders: [{
        buy_orderid: '9007199254741999', appid: 570, hash_name: 'Example', price: 100,
        wallet_currency: 1, quantity: 1, quantity_remaining: 1
    }] })
    f.api.setScanFees(570, wallet, calculator)
    await f.settle()
    assert.deepEqual(f.annotations().map(node => node.textContent), ['($1.15)'])
    f.api.invalidateOrder('9007199254741999')
    await f.settle()
    assert.equal(f.annotations().length, 0)
    assert.equal(f.requests.wallets.length, 0)
    assert.equal(f.requests.fees.length, 0)
    assert.equal(f.requests.lists, 0)
    dispose()
})

test('disposing while wallet data is pending aborts that read and prevents late annotations', async () => {
    let complete
    const f = fixture({ getWallet: () => new Promise(resolve => { complete = resolve }) })
    f.row()
    const dispose = f.api.refresh()
    await f.settle()
    assert.equal(f.requests.wallets.length, 1)
    dispose()
    assert.equal(f.requests.wallets[0].aborted, true)
    complete(wallet)
    await f.settle()
    assert.equal(f.requests.fees.length, 0)
    assert.equal(f.annotations().length, 0)
    assert.equal(f.frames.size, 0)
    assert.equal(f.observers[0].disconnected, true)
    assert.equal(f.panelDisposals, 1)
    assert.equal(f.requests.lists, 0)
})
