/* Scan controls and progress on Steam's Buy Orders page. */

var SORSScanPanel = (() => {
    'use strict'

    const panelId = 'sors-scan-panel'
    const activePhases = new Set(['loading', 'scanning', 'retrying', 'stopping'])
    const phaseLabels = {
        loading: 'Loading buy orders…',
        scanning: 'Scanning buy orders',
        retrying: 'Waiting on Steam',
        stopping: 'Stopping…',
        completed: 'Scan complete',
        stopped: 'Scan stopped',
        error: 'Scan could not finish'
    }
    const gameNames = new Map([[730, 'CS2'], [570, 'Dota 2'], [440, 'Team Fortress 2'], [753, 'Steam Community Items']])

    function createElement(tag, className, text) {
        const element = document.createElement(tag)
        if (className) element.className = className
        if (text !== undefined) element.textContent = text
        return element
    }

    function findAccountNavigation(template, orderList) {
        const links = Array.from(template.querySelectorAll('a[href]'))
        const findLink = (pathname) => links.find((link) => link.origin === location.origin &&
            link.pathname.replace(/\/$/, '') === pathname && link.getClientRects().length)
        const buy = findLink('/market/buyorders')
        const sell = findLink('/market/activelistings')
        if (!buy || !sell) return null

        for (let nav = buy.parentElement; nav && nav !== template; nav = nav.parentElement) {
            if (orderList && nav.contains(orderList)) break
            if (nav.contains(sell)) return nav
        }
        return null
    }

    function mount() {
        const controller = new AbortController()
        const { signal } = controller
        let active = true
        let status
        let lastCompletedAt
        let actionError
        let pendingAction
        let collapsePreference
        let startedHere = false
        let cancelHighOrders = false
        let cancelFirstOrders = false
        let receivedStatus = false
        let receivedEndTime = false
        let receivedCollapse = false
        let receivedCancelHigh = false
        let receivedCancelFirst = false
        let frame
        let retryTimer

        const panel = createElement('section')
        panel.id = panelId
        panel.setAttribute('aria-labelledby', `${panelId}-title`)
        const header = createElement('div', 'sors-scan-header')
        const heading = createElement('h2', 'sors-scan-heading')
        const toggle = createElement('button', 'sors-scan-toggle')
        const chevron = createElement('span', 'sors-scan-chevron')
        chevron.setAttribute('aria-hidden', 'true')
        const headingText = createElement('span', 'sors-scan-heading-text')
        const title = createElement('span', 'sors-scan-title', 'Steam Order Scanner')
        title.id = `${panelId}-title`
        const compactStatus = createElement('span', 'sors-scan-compact-status')
        compactStatus.id = `${panelId}-compact-status`
        toggle.setAttribute('aria-labelledby', title.id)
        toggle.setAttribute('aria-describedby', compactStatus.id)
        toggle.setAttribute('aria-controls', `${panelId}-body`)
        headingText.append(title, compactStatus)
        toggle.append(chevron, headingText)
        heading.append(toggle)

        const controls = createElement('div', 'sors-scan-controls')
        const report = createElement('button', 'sors-scan-button', 'Report')
        const start = createElement('button', 'sors-scan-button sors-scan-start', 'Start scan')
        const stop = createElement('button', 'sors-scan-button', 'Stop')
        for (const button of [report, start, stop, toggle]) button.type = 'button'
        controls.append(report, start, stop)
        header.append(heading, controls)

        const statusLine = createElement('div', 'sors-scan-status-line')
        const statusDetails = createElement('div', 'sors-scan-status-details')
        const phaseText = createElement('span', 'sors-scan-phase')
        phaseText.setAttribute('role', 'status')
        const countText = createElement('span', 'sors-scan-count')
        const lastCompletedText = createElement('span', 'sors-scan-muted sors-scan-last-completed')
        const cancellationNotice = createElement('span', 'sors-scan-cancellation-notice')
        statusDetails.append(phaseText, countText, lastCompletedText)
        statusLine.append(statusDetails, cancellationNotice)

        const body = createElement('div', 'sors-scan-body')
        body.id = `${panelId}-body`
        const progress = createElement('progress', 'sors-scan-progress')
        progress.max = 1
        progress.value = 0
        progress.setAttribute('aria-label', 'Buy order scan progress')
        const currentItem = createElement('div', 'sors-scan-current')
        const item = createElement('span')
        const currentName = createElement('strong')
        const currentGame = createElement('span', 'sors-scan-muted')
        const retry = createElement('span', 'sors-scan-retry')
        item.append(currentName, currentGame)
        currentItem.append(item, retry)
        const results = createElement('div', 'sors-scan-results')
        const issues = createElement('div', 'sors-scan-issues')
        const latestError = createElement('div', 'sors-scan-error')
        latestError.setAttribute('role', 'status')
        const issueList = createElement('ul')
        issues.append(latestError, issueList)
        body.append(statusLine, progress, currentItem, results, issues)
        panel.append(header, body)

        function ensureMounted() {
            if (!active) return
            const template = document.getElementById('CommunityTemplate')
            if (!template) return

            // Steam's order grid identifies the bid column without localized text or generated class names.
            const orderList = template.querySelector('[style*="--grid-columns"][style*="bid-start"]')
            const nav = findAccountNavigation(template, orderList)
            if (nav) {
                if (panel.previousElementSibling !== nav) nav.after(panel)
            } else if (orderList) {
                if (panel.nextElementSibling !== orderList) orderList.before(panel)
            } else {
                const content = template.querySelector('main, [role="main"], #pagecontent') ?? template
                if (content.firstElementChild !== panel) content.prepend(panel)
            }
        }

        function isCollapsed() {
            return collapsePreference ?? !startedHere
        }

        function render() {
            if (!active) return
            const collapsed = isCollapsed()
            const phase = status?.phase
            const busy = activePhases.has(phase)
            const orderWarning = status?.orderLoadWarning
            const checked = Math.max(0, Number(status?.checked) || 0)
            const total = Math.max(0, Number(status?.total) || 0)
            const count = total || phase === 'completed' ? `${checked} / ${total}` : ''
            const label = phaseLabels[phase] || ''
            const lastCompleted = !phase && lastCompletedAt && lastCompletedAt !== 'N/A'
                ? `Last completed scan · ${lastCompletedAt}` : ''
            const retryAt = Number(status?.retryAt)
            const seconds = phase === 'retrying' && Number.isFinite(retryAt) ? Math.ceil((retryAt - Date.now()) / 1000) : 0
            const retryTime = seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : seconds > 0 ? `${seconds}s` : ''
            const autoCancel = cancelHighOrders || cancelFirstOrders
            if (collapsed) {
                const statusText = retryTime ? `Retrying in ${retryTime}` : label || lastCompleted
                const shortStatus = statusText ? [statusText] : []
                if (count) shortStatus.push(count)
                if (autoCancel) shortStatus.push('Auto-cancel on')
                const failure = actionError || (phase === 'error' && status.error)
                if (failure) shortStatus.push(failure)
                if (orderWarning && orderWarning !== failure) shortStatus.push(orderWarning)
                compactStatus.textContent = shortStatus.join(' · ')
            } else {
                compactStatus.textContent = ''
            }
            panel.dataset.phase = phase || 'idle'
            compactStatus.hidden = !collapsed || !compactStatus.textContent
            statusDetails.hidden = !phase && !lastCompleted
            if (lastCompletedText.textContent !== lastCompleted) lastCompletedText.textContent = lastCompleted
            lastCompletedText.hidden = !lastCompleted
            phaseText.hidden = !phase
            if (phaseText.textContent !== label) phaseText.textContent = label
            countText.textContent = count ? `${count} checked` : ''
            countText.hidden = !count
            progress.max = total || 1
            if (phase === 'loading') progress.removeAttribute('value')
            else progress.value = phase === 'completed' && !total ? 1 : Math.min(checked, total || 1)
            progress.hidden = !phase
            body.hidden = collapsed
            toggle.setAttribute('aria-expanded', String(!collapsed))
            toggle.title = collapsed ? 'Expand scanner' : 'Collapse scanner'
            start.hidden = busy
            stop.hidden = !busy
            start.disabled = !!pendingAction
            stop.disabled = !!pendingAction || phase === 'stopping'
            cancellationNotice.classList.toggle('is-enabled', autoCancel)
            cancellationNotice.textContent = autoCancel ? 'Auto-cancel on for all buy orders' : 'Auto-cancel off'

            const itemName = status?.itemName
            const appId = Number(status?.itemAppId)
            currentItem.hidden = !itemName && !retryTime
            item.hidden = !itemName
            currentName.textContent = itemName || ''
            currentGame.textContent = itemName && appId > 0 ? ` · ${gameNames.get(appId) ?? `App ${appId}`}` : ''
            retry.textContent = retryTime ? `Next attempt in ${retryTime}` : ''
            retry.hidden = !retryTime
            const resultParts = []
            const flagged = Number(status?.flagged)
            if (flagged > 0) resultParts.push(`${flagged} ${flagged === 1 ? 'order' : 'orders'} to review`)
            if (Number(status?.canceled)) resultParts.push(`Canceled: ${status.canceled}`)
            if (Number(status?.skipped)) resultParts.push(`Skipped: ${status.skipped}`)
            if (Number(status?.withoutSalePrice)) resultParts.push(`Sale price unavailable: ${status.withoutSalePrice}`)
            if (Number(status?.failedCancellations)) resultParts.push(`Unconfirmed cancellations: ${status.failedCancellations}`)
            results.textContent = resultParts.join(' · ')
            results.hidden = !resultParts.length

            const error = [...new Set([orderWarning, actionError || status?.error].filter(Boolean))].join(' ')
            if (latestError.textContent !== error) latestError.textContent = error
            latestError.hidden = !error
            const recentIssues = Array.isArray(status?.recentIssues) ? status.recentIssues.slice(-3) : []
            const issueSignature = JSON.stringify(recentIssues)
            if (issueList.dataset.signature !== issueSignature) {
                issueList.replaceChildren(...recentIssues.map((issue) => createElement('li', '', String(issue))))
                issueList.dataset.signature = issueSignature
            }
            issueList.hidden = !recentIssues.length
            issues.hidden = latestError.hidden && issueList.hidden
            clearTimeout(retryTimer)
            if (retryTime) retryTimer = setTimeout(render, 1000)
        }

        async function sendAction(type) {
            if (pendingAction) return
            pendingAction = type
            actionError = undefined
            render()
            try {
                const response = await chrome.runtime.sendMessage({ type })
                if (response?.error) throw new Error(response.error)
                if (response?.ok === false) throw new Error('The scanner could not complete this action.')
                if (type === 'sors-scan-start' && response?.ok) startedHere = true
            } catch (error) {
                actionError = error?.message || 'The scanner could not complete this action.'
            } finally {
                pendingAction = undefined
                render()
            }
        }

        function onStorageChanged(changes, namespace) {
            if (namespace !== 'local') return
            if (changes.scanPanelCollapsedSORS) {
                receivedCollapse = true
                collapsePreference = changes.scanPanelCollapsedSORS.newValue
            }
            if (changes.cancelHighOrdersSORS) {
                receivedCancelHigh = true
                cancelHighOrders = !!changes.cancelHighOrdersSORS.newValue
            }
            if (changes.cancelFirstOrdersSORS) {
                receivedCancelFirst = true
                cancelFirstOrders = !!changes.cancelFirstOrdersSORS.newValue
            }
            if (changes.scanEndTimeSORS) {
                receivedEndTime = true
                lastCompletedAt = changes.scanEndTimeSORS.newValue
            }
            if (changes.scanStatusSORS) {
                receivedStatus = true
                status = changes.scanStatusSORS.newValue
            }
            if (changes.scanPanelCollapsedSORS || changes.scanStatusSORS || changes.scanEndTimeSORS ||
                changes.cancelHighOrdersSORS || changes.cancelFirstOrdersSORS) render()
        }

        toggle.addEventListener('click', () => {
            collapsePreference = !isCollapsed()
            receivedCollapse = true
            render()
            chrome.storage.local.set({ scanPanelCollapsedSORS: collapsePreference })
        }, { signal })
        header.addEventListener('click', (event) => {
            if (!event.target.closest('button')) toggle.click()
        }, { signal })
        start.addEventListener('click', () => sendAction('sors-scan-start'), { signal })
        stop.addEventListener('click', () => sendAction('sors-scan-stop'), { signal })
        report.addEventListener('click', () => sendAction('sors-open-report'), { signal })
        chrome.storage.onChanged.addListener(onStorageChanged)
        chrome.storage.local.get(['scanStatusSORS', 'scanEndTimeSORS', 'scanPanelCollapsedSORS',
            'cancelHighOrdersSORS', 'cancelFirstOrdersSORS'], (saved) => {
            if (!active) return
            // Only a scan still in progress needs live controls when the panel opens.
            if (!receivedStatus && activePhases.has(saved.scanStatusSORS?.phase)) status = saved.scanStatusSORS
            if (!receivedEndTime) lastCompletedAt = saved.scanEndTimeSORS
            if (!receivedCollapse) collapsePreference = saved.scanPanelCollapsedSORS
            if (!receivedCancelHigh) cancelHighOrders = !!saved.cancelHighOrdersSORS
            if (!receivedCancelFirst) cancelFirstOrders = !!saved.cancelFirstOrdersSORS
            render()
        })
        const observer = new MutationObserver((records) => {
            if (frame !== undefined || !records.some(({ target }) => !panel.contains(target))) return
            frame = requestAnimationFrame(() => {
                frame = undefined
                ensureMounted()
            })
        })
        observer.observe(document.body, { childList: true, subtree: true })
        ensureMounted()
        render()

        function dispose() {
            active = false
            controller.abort()
            observer.disconnect()
            chrome.storage.onChanged.removeListener(onStorageChanged)
            clearTimeout(retryTimer)
            if (frame !== undefined) cancelAnimationFrame(frame)
            panel.remove()
        }
        return dispose
    }

    return { mount }
})()
