const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

function item(id, overrides = {}) {
    return { description: { market_hash_name: 'Example item' }, listing: {
        listingid: id, price: 100, steam_fee: 5, publisher_fee: 10, currencyid: 2001,
        converted_price: 9999, converted_fee: 999, converted_currencyid: 2018,
        original_amount_listed: '99', ...overrides
    } }
}

function page(total, items) {
    return { eResult: 1, cTotal: total, rgItems: items }
}

function fixture(query) {
    const nodes = []
    const requests = []
    const warnings = []
    const observers = []
    const frames = new Map()
    const timers = new Map()
    const rows = []
    let taskId = 0
    const location = new URL('https://steamcommunity.com/market/activelistings')
    function element(tag) {
        const node = {
            tagName: tag.toUpperCase(), children: [], attributes: {}, listeners: {},
            append(...children) {
                this.children.push(...children)
                for (const child of children) child.parentElement = this
            },
            setAttribute(key, value) { this.attributes[key] = value },
            addEventListener(type, callback) { this.listeners[type] = callback },
            contains(target) { return this === target || this.children.some(child => child.contains(target)) },
            matches(selector) { return selector === 'button' && this.tagName === 'BUTTON' },
            closest() { return this.parentElement?.gridCell },
            remove() { this.removed = true; this.previousElementSibling = null }
        }
        nodes.push(node)
        return node
    }
    const nav = { querySelector: () => ({}), after(node) { node.previousElementSibling = this } }
    const document = { body: {}, createElement: element, querySelector: () => ({ parentElement: nav }),
        querySelectorAll: () => rows.map(row => row.children[0]) }
    const context = vm.createContext({
        AbortController, location, document,
        console: { warn: (...args) => warnings.push(args) },
        SORSAccountMarketData: { queryAction: async (route, action, args, signal) => {
            const request = { route, action, args: JSON.parse(JSON.stringify(args)), signal }
            requests.push(request)
            return query(request, requests.length)
        } },
        MutationObserver: class {
            constructor(callback) { this.callback = callback; observers.push(this) }
            observe(target, options) { this.options = options }
            disconnect() { this.disconnected = true }
        },
        requestAnimationFrame: callback => { frames.set(++taskId, callback); return taskId },
        cancelAnimationFrame: id => frames.delete(id),
        setTimeout: callback => { timers.set(++taskId, callback); return taskId },
        clearTimeout: id => timers.delete(id)
    })
    for (const name of ['steam-currency.js', 'active-listings.js']) {
        const filename = path.join(__dirname, '../SORS/site/market', name)
        vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename })
    }
    const dispose = vm.runInContext('SORSActiveListings.refresh()', context)
    const summary = nodes.find(node => node.id === 'sors-active-listing-totals')
    const [text, button] = summary.children
    function flush(tasks) {
        for (const [id, callback] of [...tasks]) {
            tasks.delete(id)
            callback()
        }
    }
    function addRow() {
        const row = element('div')
        row.style = {}
        row.getClientRects = () => [1]
        for (const column of ['nameblock', 'price', 'quantity']) {
            const cell = element('div')
            cell.style = { getPropertyValue: () => column }
            cell.textContent = column
            row.append(cell)
        }
        rows.push(row)
        return row
    }
    return { requests, warnings, observers, frames, timers, rows, location, summary, text, button, dispose, element, addRow,
        settle: () => new Promise(setImmediate),
        flushFrames: () => flush(frames), flushTimers: () => flush(timers) }
}

test('current sell totals use native prices and both fees, without multiplying original listing amounts', async () => {
    const records = [item('9007199254741999'), item('9007199254742000', { price: '200', steam_fee: '10', publisher_fee: '20' }),
        item('9007199254742001', { price: 300, steam_fee: 15, publisher_fee: 30 })]
    const f = fixture(({ route, action, args }, count) => {
        assert.equal(route, '/market/actions')
        assert.equal(action, 'QueryMyListings')
        assert.deepEqual(args, [count === 1 ? 0 : 1, 100, { bGetAllData: true, category: 'active' }])
        return page(records.length, count === 1 ? records.slice(0, 1) : records.slice(1))
    })
    await f.settle()
    assert.equal(f.requests.length, 2)
    assert.equal(f.text.textContent, 'Active listings: 3 · Buyers pay: $6.90 · You receive: $6.00')
    assert.equal(f.summary.attributes['aria-busy'], 'false')
    assert.equal(f.button.disabled, false)
    assert.equal(f.warnings.length, 0)
    f.dispose()
})

test('identical repeated listing IDs are counted once and offsets include returned duplicates', async () => {
    const first = item('1')
    const second = item('2')
    const f = fixture(({ args }, count) => {
        assert.equal(args[0], count === 1 ? 0 : 2)
        return page(3, count === 1 ? [first, second] : [second, item('3')])
    })
    await f.settle()
    assert.equal(f.requests.length, 2)
    assert.equal(f.text.textContent, 'Active listings: 3 · Buyers pay: $3.45 · You receive: $3.00')
    f.dispose()
})

test('an empty current response displays zero without fee or wallet requests', async () => {
    const f = fixture(() => page(0, []))
    await f.settle()
    assert.equal(f.requests.length, 1)
    assert.equal(f.text.textContent, 'Active listings: 0')
    f.dispose()
})

for (const [name, response] of [
    ['missing current total', () => ({ eResult: 1, rgItems: [] })],
    ['failed action', () => ({ ...page(0, []), eResult: 21 })],
    ['missing price', () => page(1, [item('1', { price: undefined })])],
    ['missing publisher fee', () => page(1, [item('1', { publisher_fee: undefined })])],
    ['negative fee', () => page(1, [item('1', { steam_fee: -1 })])],
    ['unsafe numeric ID', () => page(1, [item(9007199254741999)])],
    ['mixed currencies', () => page(2, [item('1'), item('2', { currencyid: 2018 })])],
    ['conflicting duplicate', () => page(1, [item('1'), item('1', { price: 200 })])],
    ['too many unique listings', () => page(1, [item('1'), item('2')])],
    ['unsafe sum', () => page(1, [item('1', { price: Number.MAX_SAFE_INTEGER })])],
    ['changed total', count => count === 1 ? page(2, [item('1')]) : page(1, [item('2')])],
    ['partial list', count => count === 1 ? page(2, [item('1')]) : page(2, [])],
    ['repeated page without progress', () => page(2, [item('1')])]
]) {
    test('incomplete or inconsistent sell data shows unavailable: ' + name, async () => {
        const f = fixture((request, count) => response(count))
        await f.settle()
        assert.equal(f.text.textContent, 'Listing totals unavailable')
        assert.equal(f.warnings.length, 1)
        assert.ok(f.requests.length <= 2)
        assert.equal(f.button.disabled, false)
        f.dispose()
    })
}

test('native page replacement remounts the summary without rereading all listings; modifications and Refresh reload', async () => {
    const f = fixture(() => page(1, [item('1')]))
    await f.settle()
    const observer = f.observers[0]
    f.addRow()
    observer.callback([{ type: 'childList', target: {}, addedNodes: [{}], removedNodes: [] }])
    f.flushFrames()
    f.rows.splice(0)
    f.addRow()
    f.summary.previousElementSibling = null
    observer.callback([{ type: 'childList', target: {}, addedNodes: [{}], removedNodes: [{}] }])
    f.flushFrames()
    f.flushTimers()
    await f.settle()
    assert.ok(f.summary.previousElementSibling)
    assert.equal(f.requests.length, 1)

    const nativeButton = f.element('button')
    nativeButton.parentElement = { gridCell: { style: { getPropertyValue: () => 'modify' } } }
    observer.callback([{ type: 'attributes', attributeName: 'disabled', target: nativeButton }])
    observer.callback([{ type: 'attributes', attributeName: 'disabled', target: nativeButton }])
    assert.equal(f.timers.size, 1)
    f.flushFrames()
    f.flushTimers()
    await f.settle()
    assert.equal(f.requests.length, 2)

    f.rows[0].children[1].textContent = 'New price'
    observer.callback([{ type: 'characterData', target: f.rows[0].children[1] }])
    f.flushFrames()
    f.flushTimers()
    await f.settle()
    assert.equal(f.requests.length, 3)
    f.button.listeners.click()
    await f.settle()
    assert.equal(f.requests.length, 4)
    f.dispose()
})

test('Refresh recovers from a read failure and coalesces requests while loading', async () => {
    let complete
    const f = fixture((request, count) => {
        if (count === 1) throw new Error('HTTP 429')
        if (count === 2) return new Promise(resolve => { complete = resolve })
        return page(0, [])
    })
    await f.settle()
    assert.equal(f.text.textContent, 'Listing totals unavailable')
    f.button.listeners.click()
    assert.equal(f.button.disabled, true)
    f.button.listeners.click()
    f.button.listeners.click()
    assert.equal(f.requests.length, 2)
    complete(page(0, []))
    await f.settle()
    assert.equal(f.requests.length, 3)
    assert.equal(f.text.textContent, 'Active listings: 0')
    f.dispose()
})

test('leaving the page cancels pending work and does not render late results', async () => {
    let complete
    const f = fixture(() => new Promise(resolve => { complete = resolve }))
    const nativeButton = f.element('button')
    nativeButton.parentElement = { gridCell: { style: { getPropertyValue: () => 'modify' } } }
    f.observers[0].callback([{ type: 'attributes', attributeName: 'disabled', target: nativeButton }])
    f.location.pathname = '/market/buyorders'
    f.dispose()
    assert.equal(f.requests[0].signal.aborted, true)
    assert.equal(f.observers[0].disconnected, true)
    assert.equal(f.timers.size, 0)
    assert.equal(f.frames.size, 0)
    complete(page(1, [item('1')]))
    await f.settle()
    assert.equal(f.requests.length, 1)
    assert.equal(f.summary.removed, true)
    assert.equal(f.text.textContent, 'Loading listing totals…')
})
