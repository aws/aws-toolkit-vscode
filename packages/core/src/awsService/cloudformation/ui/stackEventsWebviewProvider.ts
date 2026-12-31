/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { WebviewView, WebviewViewProvider, Disposable } from 'vscode'
import { StackEvent } from '@aws-sdk/client-cloudformation'
import { LanguageClient } from 'vscode-languageclient/node'
import { extractErrorMessage, getStackStatusClass, isStackInTransientState } from '../utils'
import { GetStackEventsRequest, ClearStackEventsRequest } from '../stacks/actions/stackActionProtocol'
import { StackViewCoordinator } from './stackViewCoordinator'
import { arnToConsoleTabUrl, operationIdToConsoleUrl, externalLinkSvg, consoleLinkStyles } from '../consoleLinksUtils'
import { encodeHTML, getRandomString } from '../../../shared/utilities/textUtilities'

const EventsPerPage = 50
const RefreshIntervalMs = 5000

interface StackEventWithOperationId extends StackEvent {
    OperationId?: string
}

interface GroupedEvent extends StackEventWithOperationId {
    isParent?: boolean
    groupId: string
    groupParentId?: string
}

export class StackEventsWebviewProvider implements WebviewViewProvider, Disposable {
    private view?: WebviewView
    private stackName?: string
    private stackArn?: string
    private allEvents: StackEventWithOperationId[] = []
    private currentPage = 0
    private nextToken?: string
    private refreshTimer?: NodeJS.Timeout
    private expandedGroups = new Set<string>()
    private readonly coordinatorSubscription: Disposable

    constructor(
        private readonly client: LanguageClient,
        coordinator: StackViewCoordinator
    ) {
        this.coordinatorSubscription = coordinator.onDidChangeStack(async (state) => {
            try {
                if (state.stackName && !state.isChangeSetMode) {
                    this.stopAutoRefresh()
                    this.stackArn = state.stackArn
                    await this.showStackEvents(state.stackName)
                } else if (!state.stackName || state.isChangeSetMode) {
                    this.stopAutoRefresh()
                    this.stackName = undefined
                    this.stackArn = undefined
                    this.allEvents = []
                    this.render()
                }

                if (state.stackStatus && !isStackInTransientState(state.stackStatus)) {
                    this.stopAutoRefresh()
                }
            } catch (error) {
                // Silently handle errors to prevent breaking the coordinator
            }
        })
    }

    async showStackEvents(stackName: string): Promise<void> {
        this.stackName = stackName
        this.allEvents = []
        this.currentPage = 0
        this.nextToken = undefined
        this.expandedGroups.clear()

        try {
            const result = await this.client.sendRequest(GetStackEventsRequest, { stackName })
            this.allEvents = result.events
            this.nextToken = result.nextToken

            if (this.allEvents.length > 0 && this.allEvents[0].OperationId) {
                this.expandedGroups.add(`op-${this.allEvents[0].OperationId}`)
            }
        } catch (error) {
            this.renderError(`Failed to load events: ${extractErrorMessage(error)}`)
        }

        this.render()
        this.startAutoRefresh()
    }

    resolveWebviewView(webviewView: WebviewView): void {
        this.view = webviewView
        webviewView.webview.options = { enableScripts: true }
        webviewView.onDidDispose(() => {
            this.stopAutoRefresh()
        })
        webviewView.onDidChangeVisibility(() => {
            if (webviewView.visible) {
                this.render()
                this.startAutoRefresh()
            } else {
                this.stopAutoRefresh()
            }
        })

        webviewView.webview.onDidReceiveMessage(async (message: { command: string; groupId?: string }) => {
            if (message.command === 'nextPage') {
                await this.nextPage()
            } else if (message.command === 'prevPage') {
                await this.prevPage()
            } else if (message.command === 'toggle' && message.groupId) {
                if (this.expandedGroups.has(message.groupId)) {
                    this.expandedGroups.delete(message.groupId)
                } else {
                    this.expandedGroups.add(message.groupId)
                }
                this.render()
            }
        })

        this.render()
    }

    dispose(): void {
        this.stopAutoRefresh()
        if (this.stackName) {
            void this.client.sendRequest(ClearStackEventsRequest, { stackName: this.stackName })
        }
        this.coordinatorSubscription.dispose()
    }

    private async loadEvents(): Promise<void> {
        if (!this.stackName || !this.nextToken) {
            return
        }

        try {
            const result = await this.client.sendRequest(GetStackEventsRequest, {
                stackName: this.stackName,
                nextToken: this.nextToken,
            })

            this.allEvents.push(...result.events)
            this.nextToken = result.nextToken
        } catch (error) {
            this.renderError(`Failed to load events: ${extractErrorMessage(error)}`)
        }
    }

    private async refresh(): Promise<void> {
        if (!this.stackName) {
            return
        }

        try {
            const result = await this.client.sendRequest(GetStackEventsRequest, {
                stackName: this.stackName,
                refresh: true,
            })

            if (result.gapDetected) {
                const initialResult = await this.client.sendRequest(GetStackEventsRequest, {
                    stackName: this.stackName,
                })
                this.allEvents = initialResult.events
                this.nextToken = initialResult.nextToken
                this.currentPage = 0
                this.render('Event history reloaded due to high activity')
            } else if (result.events.length > 0) {
                this.allEvents.unshift(...result.events)
                this.currentPage = 0
                this.render()
            }
        } catch (error) {
            this.renderError(`Failed to refresh events: ${extractErrorMessage(error)}`)
        }
    }

    private async nextPage(): Promise<void> {
        const totalPages = Math.ceil(this.allEvents.length / EventsPerPage)
        const nextPageIndex = this.currentPage + 1

        if (nextPageIndex < totalPages) {
            this.currentPage = nextPageIndex
            this.render()
        } else if (this.nextToken) {
            await this.loadEvents()
            this.currentPage = nextPageIndex
            this.render()
        }
    }

    private async prevPage(): Promise<void> {
        if (this.currentPage > 0) {
            this.currentPage--
            this.render()
        } else {
            await this.refresh()
        }
    }

    private startAutoRefresh(): void {
        this.stopAutoRefresh()
        this.refreshTimer = setInterval(() => void this.refresh(), RefreshIntervalMs)
    }

    private stopAutoRefresh(): void {
        if (this.refreshTimer) {
            clearInterval(this.refreshTimer)
            this.refreshTimer = undefined
        }
    }

    private groupEvents(events: StackEventWithOperationId[]): GroupedEvent[] {
        const operationGroups = new Map<string, StackEventWithOperationId[]>()
        const eventsWithoutOperationId: StackEventWithOperationId[] = []

        for (const event of events) {
            if (event.OperationId) {
                if (!operationGroups.has(event.OperationId)) {
                    operationGroups.set(event.OperationId, [])
                }
                operationGroups.get(event.OperationId)!.push(event)
            } else {
                eventsWithoutOperationId.push(event)
            }
        }

        const grouped: GroupedEvent[] = []

        for (const [operationId, operationEvents] of operationGroups.entries()) {
            const groupId = `op-${operationId}`

            const hookEvent = operationEvents.find((e) => e.HookType)
            const parentEvent = { ...operationEvents[0] }
            if (hookEvent && !parentEvent.HookType) {
                parentEvent.HookType = hookEvent.HookType
                parentEvent.HookStatus = hookEvent.HookStatus
            }

            grouped.push({
                ...parentEvent,
                groupId,
                isParent: true,
            })

            for (const [index, event] of operationEvents.entries()) {
                grouped.push({
                    ...event,
                    groupId: `${groupId}-${index}`,
                    groupParentId: groupId,
                    isParent: false,
                })
            }
        }

        for (const [index, event] of eventsWithoutOperationId.entries()) {
            grouped.push({
                ...event,
                groupId: `flat-${index}`,
                isParent: true,
            })
        }

        return grouped
    }

    private renderError(message: string): void {
        if (!this.view || !this.view.visible) {
            return
        }
        this.view.webview.html = `<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">
    <style>
        body {
            font-family: var(--vscode-font-family);
            padding: 20px;
            color: var(--vscode-errorForeground);
        }
    </style>
</head>
<body>
    <h3>Error</h3>
    <p>${encodeHTML(message)}</p>
</body>
</html>`
    }

    private render(notification?: string): void {
        if (!this.view || !this.view.visible) {
            return
        }

        const groupedEvents = this.groupEvents(this.allEvents)
        const hasHooks = this.allEvents.some((e) => e.HookType)
        const start = this.currentPage * EventsPerPage
        const end = start + EventsPerPage
        const pageEvents = groupedEvents.slice(start, end)
        const totalPages = Math.ceil(groupedEvents.length / EventsPerPage)
        const hasMore = this.nextToken !== undefined

        this.view.webview.html = this.getHtml(
            pageEvents,
            this.currentPage + 1,
            totalPages,
            hasMore,
            this.allEvents.length,
            hasHooks,
            notification
        )
    }

    private getHtml(
        events: GroupedEvent[],
        currentPage: number,
        totalPages: number,
        hasMore: boolean,
        totalEvents: number,
        hasHooks: boolean,
        notification?: string
    ): string {
        const emptyMessage =
            totalEvents === 0
                ? '<div style="padding:20px;text-align:center;color:var(--vscode-descriptionForeground);">No events found.</div>'
                : ''

        const nonce = getRandomString()

        return /* HTML */ `<!doctype html>
            <html>
                <head>
                    <meta charset="UTF-8" />
                    <meta
                        http-equiv="Content-Security-Policy"
                        content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';"
                    />
                    <style>
                        body {
                            font-family: var(--vscode-font-family);
                            padding: 0;
                            margin: 0;
                            color: var(--vscode-foreground);
                            font-size: 12px;
                        }
                        .header {
                            position: sticky;
                            top: 0;
                            background: var(--vscode-editor-background);
                            z-index: 10;
                            padding: 8px;
                            border-bottom: 1px solid var(--vscode-panel-border);
                        }
                        .header-content {
                            display: flex;
                            justify-content: space-between;
                            align-items: center;
                        }
                        .stack-info {
                            display: inline-flex;
                            gap: 6px;
                            align-items: center;
                        }
                        ${consoleLinkStyles} .event-count {
                            font-size: 11px;
                            color: var(--vscode-descriptionForeground);
                        }
                        .pagination {
                            display: flex;
                            gap: 8px;
                            align-items: center;
                        }
                        button {
                            background: var(--vscode-button-background);
                            color: var(--vscode-button-foreground);
                            border: none;
                            padding: 4px 12px;
                            cursor: pointer;
                            border-radius: 2px;
                        }
                        button:hover {
                            background: var(--vscode-button-hoverBackground);
                        }
                        button:disabled {
                            opacity: 0.5;
                            cursor: not-allowed;
                        }
                        .content {
                            padding: 8px;
                        }
                        table {
                            width: 100%;
                            border-collapse: collapse;
                        }
                        th,
                        td {
                            padding: 8px;
                            text-align: left;
                            border-bottom: 1px solid var(--vscode-panel-border);
                        }
                        th {
                            background: var(--vscode-sideBar-background);
                            font-weight: 600;
                            position: sticky;
                            top: 56px;
                            z-index: 5;
                        }
                        .parent-row {
                            cursor: pointer;
                            font-weight: 500;
                            background: var(--vscode-sideBarSectionHeader-background);
                        }
                        .parent-row:hover {
                            background: var(--vscode-list-hoverBackground);
                        }
                        .parent-row td {
                            border-bottom: 2px solid var(--vscode-panel-border);
                        }
                        .child-row {
                            display: none;
                        }
                        .child-row.visible {
                            display: table-row;
                        }
                        .child-row:hover {
                            background: var(--vscode-list-hoverBackground);
                        }
                        .chevron {
                            display: inline-block;
                            width: 12px;
                            transition: transform 0.15s;
                        }
                        .chevron.expanded {
                            transform: rotate(90deg);
                        }
                        .hook-name {
                            cursor: context-menu;
                            text-decoration: underline dotted;
                        }
                        .status-complete {
                            color: #3fb950;
                        }
                        .status-failed {
                            color: #f85149;
                        }
                        .status-progress {
                            color: #d29922;
                        }
                        .notification {
                            background: var(--vscode-inputValidation-warningBackground);
                            border: 1px solid var(--vscode-inputValidation-warningBorder);
                            color: var(--vscode-inputValidation-warningForeground);
                            padding: 8px 12px;
                            margin: 8px;
                            border-radius: 3px;
                        }
                        .dim {
                            color: var(--vscode-descriptionForeground);
                        }
                    </style>
                </head>
                <body>
                    <div class="header">
                        <div class="header-content">
                            <div class="stack-info">
                                ${encodeHTML(this.stackName ?? '')}
                                ${this.stackArn
                                    ? `<a href="${arnToConsoleTabUrl(this.stackArn, 'events')}" class="console-link" title="View in AWS Console">${externalLinkSvg()}</a>`
                                    : ''}
                                <span class="event-count">(${totalEvents} events${hasMore ? ' loaded' : ''})</span>
                            </div>
                            <div class="pagination">
                                <span>Page ${currentPage} of ${totalPages || 1}</span>
                                <button id="prevPage" ${currentPage === 1 ? 'disabled' : ''}>Previous</button>
                                <button id="nextPage" ${currentPage >= totalPages && !hasMore ? 'disabled' : ''}>
                                    ${currentPage >= totalPages && hasMore ? 'Load More' : 'Next'}
                                </button>
                            </div>
                        </div>
                    </div>
                    ${notification ? `<div class="notification">${encodeHTML(notification)}</div>` : ''}
                    <div class="content">
                        ${emptyMessage ||
                        `<table>
<thead><tr>
<th>Operation ID</th>
<th>Timestamp</th>
<th>Logical ID</th>
<th>Status</th>
<th>Status Reason</th>
${hasHooks ? '<th>Hook Invocation</th>' : ''}
</tr></thead>
<tbody>
${events.map((e) => this.renderEventRow(e, hasHooks)).join('')}
</tbody>
</table>`}
                    </div>
                    <script nonce="${nonce}">
                        const vscode = acquireVsCodeApi()
                        document
                            .getElementById('prevPage')
                            ?.addEventListener('click', () => vscode.postMessage({ command: 'prevPage' }))
                        document
                            .getElementById('nextPage')
                            ?.addEventListener('click', () => vscode.postMessage({ command: 'nextPage' }))
                        for (const row of document.querySelectorAll('[data-group-id]')) {
                            row.addEventListener('click', () =>
                                vscode.postMessage({ command: 'toggle', groupId: row.getAttribute('data-group-id') })
                            )
                        }
                        for (const el of document.querySelectorAll('.hook-name')) {
                            el.addEventListener('contextmenu', (e) => copyHookName(e, el.dataset.hookName))
                        }
                        function copyHookName(e, name) {
                            e.preventDefault()
                            const el = e.target
                            const orig = el.textContent
                            navigator.clipboard.writeText(name).then(
                                () => showCopyResult(el, orig, 'Copied'),
                                () => showCopyResult(el, orig, 'Copy failed')
                            )
                        }
                        function showCopyResult(el, orig, text) {
                            el.textContent = text
                            setTimeout(() => {
                                el.textContent = orig
                            }, 1000)
                        }
                    </script>
                </body>
            </html>`
    }

    private renderEventRow(event: GroupedEvent, hasHooks: boolean): string {
        const hookCell = hasHooks
            ? `<td>${event.HookType ? `<span class="hook-name" data-hook-name="${encodeHTML(event.HookType)}">${encodeHTML(event.HookType)}</span> (${encodeHTML(event.HookStatus ?? '-')})` : '-'}</td>`
            : ''

        // Builds the Operation ID cell. The console URL and the displayed id are both
        // HTML-entity-encoded because OperationId is attacker-influenced API data.
        const opIdDisplay = (): string => {
            const opUrl =
                event.OperationId && this.stackArn
                    ? operationIdToConsoleUrl(this.stackArn, event.OperationId)
                    : undefined
            return opUrl
                ? `<a href="${encodeHTML(opUrl)}">${encodeHTML(event.OperationId ?? '')}</a>`
                : encodeHTML(event.OperationId ?? '-')
        }

        if (event.isParent) {
            const expanded = this.expandedGroups.has(event.groupId)
            const chevron = event.OperationId ? `<span class="chevron ${expanded ? 'expanded' : ''}">▶</span>` : ''

            return `<tr class="parent-row" ${event.OperationId ? `data-group-id="${encodeHTML(event.groupId)}"` : ''}>
<td>${chevron} ${opIdDisplay()}</td>
<td>${event.Timestamp ? new Date(event.Timestamp).toLocaleString() : '-'}</td>
<td>${encodeHTML(event.LogicalResourceId ?? '-')}</td>
<td class="${getStackStatusClass(event.ResourceStatus)}">${encodeHTML(event.ResourceStatus ?? '-')}</td>
<td>${encodeHTML(event.ResourceStatusReason ?? '-')}</td>
${hookCell}
</tr>`
        }

        return `<tr class="child-row ${this.expandedGroups.has(event.groupParentId!) ? 'visible' : ''} child-${encodeHTML(event.groupParentId ?? '')}">
<td>${opIdDisplay()}</td>
<td>${event.Timestamp ? new Date(event.Timestamp).toLocaleString() : '-'}</td>
<td>${encodeHTML(event.LogicalResourceId ?? '-')}</td>
<td class="${getStackStatusClass(event.ResourceStatus)}">${encodeHTML(event.ResourceStatus ?? '-')}</td>
<td>${encodeHTML(event.ResourceStatusReason ?? '-')}</td>
${hookCell}
</tr>`
    }
}
