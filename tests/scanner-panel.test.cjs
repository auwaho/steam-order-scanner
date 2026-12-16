const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

const panelSource = fs.readFileSync(path.join(__dirname, '../SORS/site/scanner/panel.js'), 'utf8')
const marketUrl = 'https://steamcommunity.com/market/buyorders'

class Element {
    constructor(tagName, attributes = {}) {
        this.tagName = tagName.toUpperCase()
        this.attributes = attributes
        this.id = attributes.id ?? ''
        this.children = []
        this.parentElement = null
        this.dataset = {}
        this.classList = { toggle() {} }
        this.insertions = 0
    }

    get href() { return new URL(this.attributes.href, marketUrl).href }
    get origin() { return new URL(this.href).origin }
    get pathname() { return new URL(this.href).pathname }
    get firstElementChild() { return this.children[0] ?? null }
    get previousElementSibling() { return this.parentElement?.children[this.parentElement.children.indexOf(this) - 1] ?? null }
    get nextElementSibling() { return this.parentElement?.children[this.parentElement.children.indexOf(this) + 1] ?? null }

    setAttribute(name, value) { this.attributes[name] = value }
    getAttribute(name) { return this.attributes[name] ?? null }
    addEventListener() {}
    getClientRects() { return [1] }

    insertBefore(child, reference) {
        if (child === reference) return
        child.remove()
        const index = reference ? this.children.indexOf(reference) : this.children.length
        assert.ok(index >= 0)
        this.children.splice(index, 0, child)
        child.parentElement = this
        child.insertions++
    }

    append(...children) { for (const child of children) this.insertBefore(child, null) }
    prepend(child) { this.insertBefore(child, this.firstElementChild) }
    before(child) { this.parentElement.insertBefore(child, this) }
    after(child) { this.parentElement.insertBefore(child, this.nextElementSibling) }

    replaceChildren(...children) {
        for (const child of [...this.children]) child.remove()
        this.append(...children)
    }

    remove() {
        if (!this.parentElement) return
        const siblings = this.parentElement.children
        siblings.splice(siblings.indexOf(this), 1)
        this.parentElement = null
    }

    contains(target) { return this === target || this.children.some(child => child.contains(target)) }

    querySelectorAll(selector) {
        const matches = node => selector.split(',').some(part => {
            part = part.trim()
            if (part === 'a[href]') return node.tagName === 'A' && node.attributes.href !== undefined
            if (part === '[style*="--grid-columns"][style*="bid-start"]') {
                const style = node.attributes.style ?? ''
                return style.includes('--grid-columns') && style.includes('bid-start')
            }
            if (part === '[role="main"]') return node.attributes.role === 'main'
            if (part.startsWith('#')) return node.id === part.slice(1)
            return node.tagName.toLowerCase() === part
        })
        return this.children.flatMap(child => [...(matches(child) ? [child] : []), ...child.querySelectorAll(selector)])
    }

    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }
}

function fixture() {
    const body = new Element('body')
    const template = new Element('div', { id: 'CommunityTemplate' })
    const main = new Element('main')
    body.append(template)
    template.append(main)
    const frames = new Map()
    const storageListeners = new Set()
    let observer
    let nextFrame = 0
    const context = vm.createContext({
        AbortController, URL, clearTimeout, setTimeout, location: new URL(marketUrl),
        document: {
            body,
            createElement: tagName => new Element(tagName),
            getElementById: id => body.querySelector('#' + id),
            querySelector: selector => body.querySelector(selector)
        },
        chrome: { storage: {
            local: { get(_keys, callback) { callback({}) } },
            onChanged: {
                addListener: listener => storageListeners.add(listener),
                removeListener: listener => storageListeners.delete(listener)
            }
        } },
        MutationObserver: class {
            constructor(callback) { this.callback = callback; observer = this }
            observe() {}
            disconnect() { this.disconnected = true }
        },
        requestAnimationFrame: callback => { frames.set(++nextFrame, callback); return nextFrame },
        cancelAnimationFrame: frame => frames.delete(frame)
    })
    vm.runInContext(panelSource, context, { filename: 'panel.js' })

    return {
        body, template, main, storageListeners, frames,
        mount: () => context.SORSScanPanel.mount(),
        mountedPanel: () => body.querySelector('#sors-scan-panel'),
        mutate(target) { observer.callback([{ target }]) },
        flush() {
            for (const [frame, callback] of [...frames]) {
                frames.delete(frame)
                callback()
            }
        },
        isDisconnected: () => observer.disconnected
    }
}

function orderGrid() {
    return new Element('div', { style: '--grid-columns:[nameblock-start] 1fr [bid-start] max-content' })
}

test('mounts the scanner above the native buy-order grid when navigation links are hidden', () => {
    const { main, mount, mountedPanel } = fixture()
    const hiddenNav = new Element('nav')
    for (const href of ['/market/buyorders', '/market/activelistings']) {
        const link = new Element('a', { href })
        link.getClientRects = () => []
        hiddenNav.append(link)
    }
    const grid = orderGrid()
    main.append(hiddenNav, new Element('h1'), grid)

    const dispose = mount()

    const panel = mountedPanel()
    assert.ok(panel)
    assert.equal(panel.nextElementSibling, grid)
    assert.equal(panel.parentElement, main)
    dispose()
})

test('keeps the scanner below nested same-origin navigation links', () => {
    const { main, mount, mountedPanel } = fixture()
    const nav = new Element('nav')
    const buyWrapper = new Element('div')
    buyWrapper.append(new Element('a', { href: '/market/buyorders/?p=2' }))
    const sellWrapper = new Element('div')
    sellWrapper.append(new Element('a', { href: 'https://steamcommunity.com/market/activelistings' }))
    nav.append(buyWrapper, sellWrapper)
    main.append(new Element('a', { href: 'https://example.com/market/buyorders' }), nav, new Element('h1'), orderGrid())

    const dispose = mount()

    assert.equal(nav.nextElementSibling, mountedPanel())
    dispose()
})

test('mounts on an empty page and keeps one panel through Steam grid replacements', () => {
    const { body, main, frames, storageListeners, mount, mountedPanel, mutate, flush, isDisconnected } = fixture()
    main.append(new Element('div'))
    const dispose = mount()
    const panel = mountedPanel()
    assert.ok(panel)
    assert.equal(main.firstElementChild, panel)

    const grid = orderGrid()
    main.append(new Element('h1'), grid)
    mutate(main)
    flush()
    assert.equal(panel.nextElementSibling, grid)

    const replacement = orderGrid()
    main.replaceChildren(replacement)
    mutate(main)
    flush()
    assert.equal(mountedPanel(), panel)
    assert.equal(panel.nextElementSibling, replacement)

    const insertions = panel.insertions
    mutate(main)
    flush()
    assert.equal(panel.insertions, insertions)
    assert.equal(body.querySelectorAll('#sors-scan-panel').length, 1)

    mutate(main)
    dispose()
    assert.equal(frames.size, 0)
    assert.equal(storageListeners.size, 0)
    assert.equal(isDisconnected(), true)
    assert.equal(mountedPanel(), null)
})
