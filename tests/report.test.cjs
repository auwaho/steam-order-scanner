const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

const extension = path.resolve(__dirname, '../SORS')
const source = relative => fs.readFileSync(path.join(extension, relative), 'utf8')

function element(tag = 'div') {
    const attributes = new Map()
    const listeners = new Map()
    return {
        tag, children: [], textContent: '', value: '',
        get childNodes() { return this.children },
        appendChild(node) {
            if (node.tag === 'fragment') this.children.push(...node.children)
            else this.children.push(node)
            return node
        },
        append(...nodes) {
            for (const node of nodes) {
                this.children = this.children.filter(child => child !== node)
                this.appendChild(node)
            }
        },
        insertCell() { return this.appendChild(element('td')) },
        insertBefore(node, next) {
            const index = next ? this.children.indexOf(next) : this.children.length
            this.children.splice(index, 0, node)
        },
        replaceChildren() { this.children = [] },
        addEventListener(event, listener) { listeners.set(event, listener) },
        dispatch(event, details = {}) { listeners.get(event)?.({ type: event, button: 0, ...details }) },
        click(details) { this.dispatch('click', details) },
        setAttribute(key, value) { attributes.set(key, value) },
        removeAttribute(key) { attributes.delete(key) },
        getAttribute(key) { return attributes.get(key) }
    }
}

function openReport(initial, session = new Map()) {
    const ids = new Map()
    function getElementById(id) {
        if (!ids.has(id)) ids.set(id, element())
        return ids.get(id)
    }
    function buttonsFor(attribute) {
        const matches = source('ext/report/report.html').matchAll(new RegExp('data-' + attribute + '="([^"]+)"', 'g'))
        return [...matches].map(([, key]) => ({
            ...element('button'), parentElement: element('th'), dataset: { [attribute]: key }
        }))
    }
    const buttons = buttonsFor('sort')
    const filters = buttonsFor('filter')
    getElementById('reportTable').querySelectorAll = () => buttons
    getElementById('filters').querySelectorAll = () => filters
    let update
    const context = vm.createContext({
        URLSearchParams,
        sessionStorage: {
            getItem: key => session.get(key) ?? null,
            setItem: (key, value) => session.set(key, String(value))
        },
        document: { getElementById, createElement: element, createDocumentFragment: () => element('fragment') },
        chrome: { storage: {
            local: { get: (_keys, callback) => callback(initial) },
            onChanged: { addListener: listener => { update = listener } }
        } }
    })
    vm.runInContext(source('ext/report/report.js'), context)
    return {
        sort: key => buttons.find(button => button.dataset.sort === key),
        filter: key => filters.find(button => button.dataset.filter === key),
        context,
        getElementById,
        update(changes) {
            update(Object.fromEntries(Object.entries(changes).map(([key, newValue]) => [key, { newValue }])), 'local')
        },
        get rows() { return getElementById('badOrd').children },
        get visibleRows() { return this.rows.filter(row => !row.hidden) }
    }
}

const entry = (name, price = '1.00') => [570, name, price, '1.16', '0.88', '1.01', true]
const rowName = row => row.children[0].children[0].textContent
const itemLink = row => row.children[0].children[0]
const lastOpened = report => report.rows.filter(row => row.getAttribute('data-last-opened') === '')

test('a failed scan can show the last completed report without hiding the current failure', () => {
    const report = openReport({
        scanStatusSORS: { runId: 'new', phase: 'error', error: 'Steam request failed (429)' },
        scanTableBadSORS: [],
        scanPrefSuffSORS: ['$', ''],
        scanLastCompletedSORS: { runId: 'previous', rows: [entry('Saved')], currencyAffixes: ['', '₴'], finishedAt: 'Yesterday' }
    })
    assert.equal(report.getElementById('scanStatus').textContent, 'Scan failed')
    assert.equal(report.getElementById('scanIssue').textContent, 'Steam request failed (429)')
    assert.equal(report.getElementById('lastScan').textContent, 'Yesterday')
    assert.equal(rowName(report.rows[0]), 'Saved')
    assert.equal(report.rows[0].children[2].textContent, '1.00₴')
    assert.equal(report.filter('all').textContent, 'All 1')
    assert.equal(report.getElementById('scanCounts').hidden, true)
    const switchReport = report.getElementById('switchReport')
    assert.equal(switchReport.hidden, false)
    assert.equal(switchReport.textContent, 'View current scan')
    switchReport.click()
    assert.equal(report.rows.length, 0)
    assert.equal(report.filter('all').textContent, 'All 0')
    assert.equal(switchReport.textContent, 'View last completed report')
})

test('a completed snapshot with no live report still shows its rows and its currency', () => {
    const report = openReport({ scanLastCompletedSORS: {
        rows: [entry('Last item')], currencyAffixes: ['', '€'], finishedAt: 'Yesterday'
    } })
    assert.equal(report.getElementById('scanStatus').textContent, 'Last completed scan')
    assert.equal(report.getElementById('switchReport').hidden, true)
    assert.deepEqual(report.visibleRows.map(rowName), ['Last item'])
    assert.equal(report.rows[0].children[2].textContent, '1.00€')
})

test('the displayed report keeps its order-load warning alongside later scan issues', () => {
    const warning = 'Loaded 50 buy orders. Steam reported 60.'
    const savedWarning = 'Loaded 40 buy orders. Steam reported 45.'
    const status = { runId: 'live', phase: 'scanning', checked: 1, total: 50, orderLoadWarning: warning }
    const report = openReport({
        scanStatusSORS: status,
        scanTableBadSORS: [entry('Current')],
        scanLastCompletedSORS: {
            runId: 'previous', rows: [entry('Saved')], currencyAffixes: ['$', ''], orderLoadWarning: savedWarning
        }
    })
    const issue = report.getElementById('scanIssue')
    assert.equal(issue.hidden, false)
    assert.equal(issue.textContent, warning)

    report.update({ scanStatusSORS: { ...status, recentIssues: ['Current item: Steam request failed (429)'] } })
    assert.equal(issue.textContent, warning + ' Current item: Steam request failed (429)')
    report.getElementById('switchReport').click()
    assert.equal(issue.textContent, savedWarning + ' Current item: Steam request failed (429)')
    report.getElementById('switchReport').click()
    assert.equal(issue.textContent, warning + ' Current item: Steam request failed (429)')

    report.update({ scanStatusSORS: { ...status, recentIssues: [warning] } })
    assert.equal(issue.textContent, warning)
})

test('the status line includes the active item and clears it after the scan completes', () => {
    const status = { runId: 'live', phase: 'scanning', checked: 1, total: 2, itemName: 'Dreams & Nightmares Case' }
    const report = openReport({ scanStatusSORS: status })
    const line = report.getElementById('scanStatus')
    assert.equal(line.textContent, 'Scanning · 1 / 2 orders · Dreams & Nightmares Case')
    assert.equal(line.title, line.textContent)

    report.update({ scanStatusSORS: { ...status, itemName: null } })
    assert.equal(line.textContent, 'Scanning · 1 / 2 orders')
    report.update({ scanStatusSORS: { ...status, phase: 'completed', checked: 2 } })
    assert.equal(line.textContent, 'Scan completed · 2 / 2 orders')
    assert.equal(line.title, line.textContent)
})

test('incoming rows preserve sorting and existing row nodes', () => {
    const rows = [entry('A', '1.00'), entry('B', '3.00')]
    const status = { runId: 'live', phase: 'scanning', checked: 2, total: 5 }
    const report = openReport({ scanStatusSORS: status, scanTableBadSORS: rows })
    report.sort('order').click()
    assert.equal(report.sort('order').parentElement.getAttribute('aria-sort'), 'descending')
    assert.deepEqual(report.rows.map(rowName), ['B', 'A'])
    const original = report.rows[0]
    const pending = entry('C', '2.00')
    report.update({ scanStatusSORS: { ...status, checked: 3 }, scanTableTailSORS: [pending] })
    assert.deepEqual(report.rows.map(rowName), ['B', 'C', 'A'])
    assert.equal(report.rows[0], original)
    assert.equal(report.filter('all').textContent, 'All 3')
    assert.equal(report.getElementById('scanCounts').hidden, true)
    report.update({ scanTableBadSORS: [...rows, pending], scanTableTailSORS: [] })
    assert.deepEqual(report.rows.map(rowName), ['B', 'C', 'A'])
    assert.equal(report.rows[0], original)
    report.sort('order').click()
    assert.deepEqual(report.rows.map(rowName), ['A', 'C', 'B'])
    assert.equal(report.sort('order').parentElement.getAttribute('aria-sort'), 'ascending')
})

test('the last opened item stays marked while rows are sorted, filtered and appended', () => {
    const entries = [entry('Alpha', '1.00'), entry('Bravo', '3.00')]
    const status = { runId: 'live', phase: 'scanning', checked: 2, total: 5 }
    const report = openReport({ scanStatusSORS: status, scanTableBadSORS: entries })
    const selected = report.rows[1]
    itemLink(selected).click()
    assert.deepEqual(lastOpened(report), [selected])
    assert.equal(itemLink(selected).getAttribute('aria-description'), 'Last opened item')

    report.sort('order').click()
    assert.equal(report.rows[0], selected)
    assert.deepEqual(lastOpened(report), [selected])
    report.filter('below').click()
    assert.equal(selected.hidden, true)
    report.filter('all').click()
    assert.equal(selected.hidden, false)

    const search = report.getElementById('reportSearch')
    search.value = 'Alpha'
    search.dispatch('input')
    assert.equal(selected.hidden, true)
    search.value = ''
    search.dispatch('input')
    report.update({ scanTableTailSORS: [entry('Charlie', '2.00')] })
    assert.deepEqual(report.rows.map(rowName), ['Bravo', 'Charlie', 'Alpha'])
    assert.deepEqual(lastOpened(report), [selected])
})

test('only opening an item listing changes the last opened marker and keeps link navigation intact', () => {
    const report = openReport({ scanTableBadSORS: [entry('A'), entry('B')] })
    const [first, second] = report.rows
    let prevented = 0
    const activation = { preventDefault() { prevented++ } }
    const gameLink = second.children[0].children[1].children[0]
    gameLink.click(activation)
    assert.equal(lastOpened(report).length, 0)

    itemLink(first).click(activation)
    itemLink(second).dispatch('auxclick', { ...activation, button: 2 })
    assert.deepEqual(lastOpened(report), [first])
    itemLink(second).dispatch('auxclick', { ...activation, button: 1 })
    assert.deepEqual(lastOpened(report), [second])
    assert.equal(itemLink(first).getAttribute('aria-description'), undefined)
    assert.equal(itemLink(second).target, '_blank')
    assert.equal(prevented, 0)
})

test('last opened selection survives a tab reload and distinguishes duplicate rows and report identities', () => {
    const session = new Map()
    const duplicate = entry('Same item')
    const status = { runId: 'live', phase: 'scanning', checked: 2, total: 3 }
    const state = {
        scanStatusSORS: status,
        scanTableBadSORS: [duplicate, duplicate],
        scanLastCompletedSORS: { runId: 'previous', rows: [duplicate, duplicate], currencyAffixes: ['', '€'] }
    }
    const original = openReport(state, session)
    itemLink(original.rows[1]).click()
    assert.deepEqual(lastOpened(original), [original.rows[1]])

    const reloaded = openReport(state, session)
    assert.deepEqual(lastOpened(reloaded), [reloaded.rows[1]])
    reloaded.getElementById('switchReport').click()
    assert.equal(lastOpened(reloaded).length, 0)
    reloaded.getElementById('switchReport').click()
    assert.deepEqual(lastOpened(reloaded), [reloaded.rows[1]])

    reloaded.update({ scanStatusSORS: { ...status, runId: 'next' } })
    assert.equal(lastOpened(reloaded).length, 0)
    const replacement = openReport({ ...state, scanTableBadSORS: [duplicate, entry('Different item')] }, session)
    assert.equal(lastOpened(replacement).length, 0)
})

test('filters use the recorded reason, handle old rows and keep searches active as rows arrive', () => {
    const both = [730, 'AK-47 | Slate (Field-Tested)', '4.72', '5.42', '4.30', '4.94', true, { belowThreshold: true }]
    const oldTop = entry('Legacy highest')
    const oldBelow = [...entry('Legacy below').slice(0, 6), false]
    const missing = [570, 'Unknown quote', '1.00', null, null, null, true]
    const report = openReport({ scanTableBadSORS: [both, oldTop, oldBelow, missing], scanPrefSuffSORS: ['$', ''] })
    assert.equal(report.filter('all').textContent, 'All 4')
    assert.equal(report.filter('top').textContent, 'Highest bid 3')
    assert.equal(report.filter('below').textContent, 'Below target 2')
    assert.equal(report.filter('missing').textContent, 'Unavailable 1')
    assert.deepEqual(report.rows[0].children.slice(2).map(cell => [cell.textContent, cell.children[0].textContent]), [
        ['$4.72', '($5.42)'], ['$4.94', '($4.30)'], ['−9.77%', '(−$0.42)']
    ])
    report.filter('below').click()
    assert.deepEqual(report.visibleRows.map(rowName), ['AK-47 | Slate', 'Legacy below'])
    const search = report.getElementById('reportSearch')
    search.value = '  fIeLd-TeStEd '
    search.dispatch('input')
    assert.deepEqual(report.visibleRows.map(rowName), ['AK-47 | Slate'])
    assert.equal(report.getElementById('scanCounts').textContent, '1 of 4 shown')
    report.update({ scanTableTailSORS: [[730, 'AK-47 | Other (Field-Tested)', '1.00', null, '0.99', '1.12', false]] })
    assert.deepEqual(report.visibleRows.map(rowName), ['AK-47 | Slate', 'AK-47 | Other'])
    report.filter('missing').click()
    assert.equal(report.getElementById('emptyReport').textContent, 'No findings match your filters.')
    search.value = ''
    search.dispatch('input')
    assert.deepEqual(report.visibleRows.map(rowName), ['Unknown quote'])
})

test('price sorts put missing amounts last in both directions and auxiliary sorts work on the same rows', () => {
    const lower = [730, 'Lower', '5.00', '5.75', '4.00', '4.60', false]
    const higher = [570, 'Higher', '1.00', '1.15', '9.00', '10.35', true]
    const unavailable = [730, 'Unavailable', '2.00', null, null, null, true]
    const report = openReport({ scanTableBadSORS: [lower, unavailable, higher] })
    for (const key of ['market', 'profit']) {
        report.sort(key).click()
        assert.deepEqual(report.rows.map(rowName), ['Higher', 'Lower', 'Unavailable'])
        report.sort(key).click()
        assert.deepEqual(report.rows.map(rowName), ['Lower', 'Higher', 'Unavailable'])
    }
    const extraSort = report.getElementById('extraSort')
    for (const [option, expected] of [
        ['scan:asc', ['Lower', 'Unavailable', 'Higher']],
        ['app:asc', ['Higher', 'Lower', 'Unavailable']],
        ['top:desc', ['Unavailable', 'Higher', 'Lower']]
    ]) {
        extraSort.value = option
        extraSort.dispatch('change')
        assert.deepEqual(report.rows.map(rowName), expected)
    }
})

test('a grouped StatTrak Music Kit keeps the exact quality in the report without Exterior', () => {
    const context = vm.createContext({ URL })
    vm.runInContext(source('site/scanner/item-prices.js'), context)
    const appid = 730
    const hash_name = 'StatTrak™ Music Kit | Austin Wintory, Bachram'
    const groupId = 'G18A20A300488012B'
    const book = { eCurrency: 1, amtMaxBuyOrder: 100, cBuyOrders: 1, cSellOrders: 1, rgCompactSellOrders: [120, 1] }
    const queryData = JSON.stringify({ queries: [{ queryKey: ['market', 'orderbook', appid, hash_name], state: { data: book } }] })
    const loaderData = [{ appid, listingQuery: { strItemName: groupId }, buckets: [{ bucket_id: hash_name, filters: [['Quality', 'strange']] }] }]
    const html = '<script id="valve-ssr-data">' + JSON.stringify({ renderContext: { queryData }, loaderData }) + '</script>'
    const parsed = context.SORSItemPrices.readItemPage(html, { appid, hash_name, wallet_currency: 1 })
    const metadata = parsed.getReportVariant()
    assert.equal(metadata.quality, 'strange')
    assert.equal(metadata.groupId, groupId)
    assert.equal(metadata.exterior, undefined)
    const { getListingUrl } = openReport({}).context
    const reportUrl = new URL(getListingUrl(appid, hash_name, metadata))
    assert.equal(reportUrl.pathname, '/market/listings/730/' + groupId)
    assert.equal(reportUrl.searchParams.get('category_Quality'), 'strange')
    assert.equal(reportUrl.searchParams.has('category_Exterior'), false)
    assert.equal(new URL(getListingUrl(570, 'Full-Bore Bonanza', metadata)).search, '')
})
