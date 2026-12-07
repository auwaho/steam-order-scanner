/* Buy-order rows and enhancements for Steam's account market page. */

var SORSBuyOrders = (() => {
    'use strict'

    const gridColumn = '--grid-column'
    const enhancement = 'data-sors-buy-enhancement'
    const breakEvenSelector = `[${enhancement}="breakeven"]`
    const priceTarget = 'data-sors-buy-price'
    const panelId = 'sors-scan-panel'
    let tooltipId = 0
    let annotations

    function getColumn(element) {
        return element.style.getPropertyValue(gridColumn).trim()
    }

    function getRowTarget(nameCell) {
        const link = nameCell.querySelector('a[href*="/market/listings/"]')
        if (!link) return null

        try {
            const url = new URL(link.href)
            const match = url.pathname.match(/^\/market\/listings\/(\d+)\/([^/]+)\/?$/)
            if (url.origin !== location.origin || !match) return null
            return [Number(match[1]), decodeURIComponent(match[2])]
        } catch {
            return null
        }
    }

    function getOrderTarget(order) {
        // Steam links buy rows to the group when one exists.
        const item = order.description?.market_bucket_group_id || order.description?.market_hash_name || order.hash_name
        return JSON.stringify([Number(order.appid), item])
    }

    function getCellValue(cell) {
        // At narrow widths Steam adds a label before the value.
        return [...cell.children].findLast((element) => element.tagName === 'SPAN' && !element.hasAttribute(enhancement))
    }

    function getCellText(cell) {
        return getCellValue(cell)?.textContent.trim() ?? ''
    }

    function matchesQuantity(quantity, order) {
        const text = getCellText(quantity).match(/^([\d.,\s]+)\s*\/\s*([\d.,\s]+)$/)
        if (!text) return false

        const purchased = Number(text[1].replace(/\D/g, ''))
        const original = Number(text[2].replace(/\D/g, ''))
        return original === Number(order.quantity) && purchased === original - Number(order.quantity_remaining)
    }

    function getOrderRowCells(row) {
        const cells = new Map([...row.children].map((cell) => [getColumn(cell), cell]))
        // On small screens Steam groups both values inside the quantity column.
        if (!cells.has('bid') && cells.has('quantity')) {
            for (const cell of cells.get('quantity').children) cells.set(getColumn(cell), cell)
        }
        const bid = cells.get('bid')
        const quantity = cells.get('quantity')
        if (bid && quantity) return { bid, quantity }
    }

    function getVisibleBids() {
        const bids = []
        for (const name of document.querySelectorAll('[style*="--grid-column"][style*="nameblock"]')) {
            if (getColumn(name) !== 'nameblock') continue
            const row = name.parentElement
            if (!row?.getClientRects().length || row.querySelector('button:disabled')) continue
            const target = getRowTarget(name)
            const cells = getOrderRowCells(row)
            const price = cells && getCellValue(cells.bid)
            if (target && price) bids.push({ appId: target[0], key: JSON.stringify(target), price, quantity: cells.quantity })
        }
        return bids
    }

    function sameWallet(first, second) {
        return !!first && !!second && first.wallet_currency === second.wallet_currency &&
            first.floor === second.floor && first.increment === second.increment
    }

    function setBreakEvenPrice(nativePrice, text) {
        let annotation = nativePrice.parentElement.querySelector(`:scope > span${breakEvenSelector}`)
        if (!annotation) {
            annotation = document.createElement('span')
            annotation.className = nativePrice.className
            annotation.setAttribute(enhancement, 'breakeven')
            const amount = document.createElement('span')
            annotation.append('(', amount, ')')
            nativePrice.after(annotation)
        }
        const amount = annotation.firstElementChild
        if (amount.textContent !== text) amount.textContent = text
        return annotation
    }

    function addPriceTooltip(amount, explanation) {
        amount.setAttribute(priceTarget, '')
        const tooltip = document.createElement('span')
        if (!tooltip.showPopover) {
            const originalTitle = amount.getAttribute('title')
            amount.title = explanation
            return () => {
                amount.removeAttribute(priceTarget)
                if (originalTitle === null) amount.removeAttribute('title')
                else amount.title = originalTitle
            }
        }

        tooltip.id = `sors-price-tooltip-${++tooltipId}`
        tooltip.className = 'sors-price-tooltip'
        tooltip.setAttribute(enhancement, 'tooltip')
        tooltip.setAttribute('popover', 'manual')
        tooltip.setAttribute('role', 'tooltip')
        tooltip.textContent = explanation
        const originalDescription = amount.getAttribute('aria-describedby')
        const description = [originalDescription, tooltip.id].filter(Boolean).join(' ')
        const addedTabStop = !amount.hasAttribute('tabindex')
        if (addedTabStop) amount.tabIndex = 0
        amount.setAttribute('aria-describedby', description)
        amount.parentElement.appendChild(tooltip)

        let timer

        function show() {
            if (timer !== undefined || tooltip.matches(':popover-open')) return
            timer = setTimeout(() => {
                timer = undefined
                if (!amount.isConnected) return
                tooltip.showPopover()

                const gap = 8
                const target = amount.getBoundingClientRect()
                const box = tooltip.getBoundingClientRect()
                const maxX = Math.max(gap, window.innerWidth - box.width - gap)
                const maxY = Math.max(gap, window.innerHeight - box.height - gap)
                const right = target.right + gap
                const left = right <= maxX ? right : target.left - gap - box.width
                const top = target.top + (target.height - box.height) / 2
                tooltip.style.left = `${Math.min(maxX, Math.max(gap, left))}px`
                tooltip.style.top = `${Math.min(maxY, Math.max(gap, top))}px`
            }, 300)
        }

        function hide() {
            clearTimeout(timer)
            timer = undefined
            if (tooltip.matches(':popover-open')) tooltip.hidePopover()
        }

        const controller = new AbortController()
        const options = { signal: controller.signal }
        amount.addEventListener('mouseenter', show, options)
        amount.addEventListener('mouseleave', hide, options)
        amount.addEventListener('focus', show, options)
        amount.addEventListener('blur', hide, options)
        amount.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') hide()
        }, options)

        return () => {
            controller.abort()
            hide()
            tooltip.remove()
            amount.removeAttribute(priceTarget)
            if (addedTabStop && amount.tabIndex === 0) amount.removeAttribute('tabindex')
            if (amount.getAttribute('aria-describedby') === description) {
                if (originalDescription === null) amount.removeAttribute('aria-describedby')
                else amount.setAttribute('aria-describedby', originalDescription)
            }
        }
    }

    function refresh() {
        const controller = new AbortController()
        const { signal } = controller
        let active = true
        let wallet
        let frame
        const fees = new Map()
        const ordersByTarget = new Map()
        const invalidated = new Set()
        const priceTooltips = new Map()

        function syncPriceTooltips(targets) {
            for (const [amount, remove] of priceTooltips) {
                if (!targets.has(amount)) {
                    remove()
                    priceTooltips.delete(amount)
                }
            }
            for (const [amount, explanation] of targets) {
                if (!priceTooltips.has(amount)) priceTooltips.set(amount, addPriceTooltip(amount, explanation))
            }
        }

        function clearRowAnnotations() {
            syncPriceTooltips(new Map())
            document.querySelectorAll(breakEvenSelector).forEach((element) => element.remove())
        }

        function scheduleRender() {
            if (!active || frame !== undefined) return
            frame = requestAnimationFrame(() => {
                frame = undefined
                if (active) render()
            })
        }

        function updateWallet(nextWallet) {
            if (!active || !nextWallet || sameWallet(wallet, nextWallet)) return
            wallet = nextWallet
            fees.clear()
            scheduleRender()
        }

        function loadWallet() {
            if (wallet !== undefined) return
            wallet = null
            SORSAccountMarketData.getMarketWallet(signal).then((value) => {
                if (!wallet) updateWallet(value)
            }).catch(() => {})
        }

        function getFees(appId) {
            if (fees.has(appId)) return fees.get(appId)
            fees.set(appId, null)
            const context = wallet
            SORSAccountMarketData.getFeeCalculator(appId, context, signal).then((calculator) => {
                setScanFees(appId, context, calculator)
            }).catch(() => {})
            return null
        }

        function render() {
            const bids = getVisibleBids()
            if (bids.length) loadWallet()
            const retained = new Set()
            const priceTargets = new Map()
            for (const { appId, key, price, quantity } of bids) {
                const text = price.textContent
                const matches = (ordersByTarget.get(key) ?? []).filter((order) =>
                    matchesQuantity(quantity, order) &&
                    parseSteamMarketBid(text, order.wallet_currency, order.wallet_currency) === order.price)
                if (matches.length && matches.every((order) => invalidated.has(order.buy_orderid))) continue
                priceTargets.set(price, 'This is the price you will pay.')
                if (!wallet) continue

                const [firstMatch] = matches
                const orderCurrency = firstMatch && matches.every((order) => order.wallet_currency === firstMatch.wallet_currency)
                    ? firstMatch.wallet_currency : undefined
                const currency = wallet.wallet_currency
                const bid = parseSteamMarketBid(text, currency, orderCurrency)
                if (bid === null) continue
                const breakeven = getFees(appId)?.buyPriceFor(bid)
                if (!Number.isSafeInteger(breakeven)) continue
                const annotation = setBreakEvenPrice(price, formatSteamMoney(breakeven, currency))
                retained.add(annotation)
                priceTargets.set(annotation.firstElementChild, 'Sell at this price to break even after fees.')
            }

            document.querySelectorAll(breakEvenSelector).forEach((element) => {
                if (!retained.has(element)) element.remove()
            })
            syncPriceTooltips(priceTargets)
        }

        function setScanData(data) {
            ordersByTarget.clear()
            invalidated.clear()
            for (const order of data?.orders ?? []) {
                const key = getOrderTarget(order)
                if (!ordersByTarget.has(key)) ordersByTarget.set(key, [])
                ordersByTarget.get(key).push(order)
            }
            updateWallet(data?.wallet)
            scheduleRender()
        }

        function setScanFees(appId, context, calculator) {
            if (!active || !sameWallet(wallet, context) || fees.get(appId) === calculator) return
            fees.set(appId, calculator)
            scheduleRender()
        }

        function invalidateOrder(id) {
            invalidated.add(id)
            scheduleRender()
        }

        const mountedAnnotations = { setScanData, setScanFees, invalidateOrder }
        annotations = mountedAnnotations
        const disposePanel = SORSScanPanel.mount()
        const observer = new MutationObserver((records) => {
            if (records.some(({ type, target, addedNodes, removedNodes }) => {
                const element = target.nodeType === 3 ? target.parentElement : target
                if (element?.closest?.(`[${enhancement}], #${panelId}`)) return false
                const cell = element?.closest?.('[style*="--grid-column"]')
                if (type === 'attributes') return cell && ['modify', 'nameblock'].includes(getColumn(cell))
                const valueChanged = cell && ['bid', 'quantity'].includes(getColumn(cell))
                if (type === 'characterData') return valueChanged
                if (type !== 'childList') return false
                return [...addedNodes, ...removedNodes].some((node) =>
                    node.nodeType === 3 ? valueChanged :
                        node.nodeType === 1 && !node.hasAttribute(enhancement) && node.id !== panelId)
            })) scheduleRender()
        })
        observer.observe(document.body, {
            subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['disabled']
        })
        scheduleRender()

        return () => {
            active = false
            controller.abort()
            if (annotations === mountedAnnotations) annotations = undefined
            observer.disconnect()
            if (frame !== undefined) cancelAnimationFrame(frame)
            disposePanel()
            clearRowAnnotations()
        }
    }

    return {
        refresh,
        setScanData(data) { annotations?.setScanData(data) },
        setScanFees(appId, wallet, calculator) { annotations?.setScanFees(appId, wallet, calculator) },
        invalidateOrder(id) { annotations?.invalidateOrder(id) }
    }
})()
