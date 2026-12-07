const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

const filename = path.join(__dirname, '../SORS/site/market/steam-currency.js')
const context = vm.createContext({})
vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename })
const parse = context.parseSteamMarketBid

test('reads displayed Steam bids with current and legacy currency formatting', () => {
    for (const [label, currency, amount] of [
        ['$0.03', 1, 3],
        ['$1,234,567.89', 1, 123456789],
        ['€1\u202f234,56', 3, 123456],
        ['1\u00a0234,56€', 3, 123456],
        ['CHF1,234.50', 4, 123450],
        ['CHF 1 234.50', 4, 123450],
        ['1 234₴', 18, 123400],
        ['0,01₴', 18, 1],
        ['1 234,05₴', 18, 123405],
        ['1 234,56 zł', 6, 123456],
        ['R$ 1.234,56', 7, 123456]
    ]) {
        assert.equal(parse(label, currency), amount, label)
    }
})

test('rejects foreign denominations, incomplete values, and malformed grouping', () => {
    for (const [label, currency] of [
        [null, 1], ['', 1], ['$1.00', 999], ['1.00', 1], ['CDN$ 1.00', 1],
        ['R$ 1,00', 1], ['$1.00', 20], ['1,00€', 18], ['$0.00', 1], ['-1₴', 18],
        ['$1', 1], ['$1.2', 1], ['$1.234', 1], ['$1.2.3', 1], ['$1e2.00', 1],
        ['$1,23.45', 1], ['$0,001.00', 1], ['$1234,567.00', 1], ['€1  234,56', 3],
        ['CHF 1,234 567.89', 4], ['1,23₴ 4,56₴', 18], ['$1.23 (bid)', 1]
    ]) {
        assert.equal(parse(label, currency), null, String(label))
    }
})

test('distinguishes currencies sharing a symbol when their numeric formats differ', () => {
    assert.equal(parse('¥ 1,234', 8), 123400)
    assert.equal(parse('¥ 1,234', 23), null)
    assert.equal(parse('¥ 1,234.00', 23), 123400)
    assert.equal(parse('¥ 1,234.00', 8), null)
    assert.equal(parse('1.234,56 kr', 9), 123456)
    assert.equal(parse('1.234,56 kr', 33), null)
    assert.equal(parse('1,234.56 kr', 33), 123456)
    assert.equal(parse('1,234.56 kr', 9), null)
})

test('only authoritative matching order currency resolves an identical displayed amount', () => {
    const label = '¥ 1,234.56'
    assert.equal(parse(label, 8), null)
    assert.equal(parse(label, 23), null)
    assert.equal(parse(label, 8, 8), 123456)
    assert.equal(parse(label, 23, 23), 123456)
    assert.equal(parse(label, 8, 23), null)
    assert.equal(parse('$1.23', 8, 8), null)
    assert.equal(parse('$1.23', 1, 20), null)
})

test('keeps every subunit through the safe integer limit', () => {
    assert.equal(parse('$90,071,992,547,409.90', 1), Number.MAX_SAFE_INTEGER - 1)
    assert.equal(parse('$90,071,992,547,409.91', 1), Number.MAX_SAFE_INTEGER)
    assert.equal(parse('$90,071,992,547,409.92', 1), null)
})
