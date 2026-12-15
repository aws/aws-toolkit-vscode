/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert'
import * as sinon from 'sinon'
import { StackEventsWebviewProvider } from '../../../../awsService/cloudformation/ui/stackEventsWebviewProvider'

describe('StackEventsWebviewProvider', () => {
    let sandbox: sinon.SinonSandbox
    let provider: StackEventsWebviewProvider
    let mockClient: any
    let coordinatorCallback: any

    function createMockView() {
        return {
            webview: {
                onDidReceiveMessage: sandbox.stub(),
                html: '',
                options: {},
            },
            onDidChangeVisibility: sandbox.stub(),
            visible: true,
            onDidDispose: sandbox.stub(),
        }
    }

    function mockSingleEventWithOperationId() {
        mockClient.sendRequest.resolves({
            events: [
                {
                    EventId: 'event-1',
                    StackName: 'test-stack',
                    Timestamp: new Date(),
                    ResourceStatus: 'CREATE_COMPLETE',
                    OperationId: 'op-123',
                },
            ],
            nextToken: undefined,
        })
    }

    beforeEach(() => {
        sandbox = sinon.createSandbox()
        mockClient = {
            sendRequest: sandbox.stub().resolves({
                events: [
                    {
                        EventId: 'event-1',
                        StackName: 'test-stack',
                        Timestamp: new Date(),
                        ResourceStatus: 'CREATE_IN_PROGRESS',
                    },
                ],
                nextToken: undefined,
            }),
        }
        const mockCoordinator: any = {
            onDidChangeStack: sandbox.stub().callsFake((callback: any) => {
                coordinatorCallback = callback
                return { dispose: () => {} }
            }),
        }
        provider = new StackEventsWebviewProvider(mockClient, mockCoordinator)
    })

    afterEach(() => {
        provider.dispose()
        sandbox.restore()
    })

    it('should load stack events', async () => {
        await provider.showStackEvents('test-stack')

        assert.strictEqual(mockClient.sendRequest.calledOnce, true)
    })

    it('should group events by operation ID', async () => {
        mockClient.sendRequest.resolves({
            events: [
                {
                    EventId: 'event-1',
                    StackName: 'test-stack',
                    Timestamp: new Date(),
                    ResourceStatus: 'CREATE_COMPLETE',
                    OperationId: 'op-123',
                },
                {
                    EventId: 'event-2',
                    StackName: 'test-stack',
                    Timestamp: new Date(),
                    ResourceStatus: 'CREATE_IN_PROGRESS',
                    OperationId: 'op-123',
                },
                {
                    EventId: 'event-3',
                    StackName: 'test-stack',
                    Timestamp: new Date(),
                    ResourceStatus: 'UPDATE_COMPLETE',
                },
            ],
            nextToken: undefined,
        })

        const view = createMockView()
        provider.resolveWebviewView(view as any)
        await provider.showStackEvents('test-stack')

        const html = view.webview.html
        assert.ok(html.includes('op-123'))
        assert.ok(html.includes('parent-row'))
        assert.ok(html.includes('child-row'))
    })

    it('should expand first operation group by default', async () => {
        mockSingleEventWithOperationId()

        const view = createMockView()
        provider.resolveWebviewView(view as any)
        await provider.showStackEvents('test-stack')

        const html = view.webview.html
        assert.ok(html.includes('expanded'))
    })

    it('should stop auto-refresh on terminal state', async () => {
        const clock = sandbox.useFakeTimers()

        await provider.showStackEvents('test-stack')

        // Simulate terminal state notification
        await coordinatorCallback({
            stackName: 'test-stack',
            isChangeSetMode: false,
            stackStatus: 'CREATE_COMPLETE',
        })

        clock.tick(10000)

        // Should not continue refreshing after terminal state
        const callCount = mockClient.sendRequest.callCount
        clock.tick(5000)
        assert.strictEqual(mockClient.sendRequest.callCount, callCount)

        clock.restore()
    })

    it('should continue auto-refresh during in-progress state', async () => {
        const clock = sandbox.useFakeTimers()

        await provider.showStackEvents('test-stack')

        await coordinatorCallback({
            stackName: 'test-stack',
            isChangeSetMode: false,
            stackStatus: 'UPDATE_IN_PROGRESS',
        })

        const initialCalls = mockClient.sendRequest.callCount
        clock.tick(5000)

        assert.strictEqual(mockClient.sendRequest.callCount > initialCalls, true)

        clock.restore()
    })

    it('should include console link with ARN when stackArn is set', async () => {
        const view = createMockView()
        provider.resolveWebviewView(view as any)

        await coordinatorCallback({
            stackName: 'test-stack',
            stackArn: 'arn:aws:cloudformation:us-west-2:123456789012:stack/test-stack/xyz-456',
            isChangeSetMode: false,
        })

        const html = view.webview.html
        assert.ok(html.includes('href="https://us-west-2.console.aws.amazon.com'))
        assert.ok(html.includes('/stacks/events?stackId='))
        assert.ok(html.includes('View in AWS Console'))
    })

    it('should not include console link when stackArn is missing', async () => {
        const view = createMockView()
        provider.resolveWebviewView(view as any)

        await coordinatorCallback({
            stackName: 'test-stack',
            stackArn: undefined,
            isChangeSetMode: false,
        })

        const html = view.webview.html
        assert.ok(!html.includes('href="https://'))
    })

    it('should show "X events loaded" in header when nextToken is available', async () => {
        mockClient.sendRequest.resolves({
            events: Array.from({ length: 50 }, (_, i) => ({
                EventId: `event-${i}`,
                StackName: 'test-stack',
                Timestamp: new Date(),
                ResourceStatus: 'CREATE_IN_PROGRESS',
            })),
            nextToken: 'token123',
        })

        const view = createMockView()
        provider.resolveWebviewView(view as any)
        await provider.showStackEvents('test-stack')

        const html = view.webview.html
        assert.ok(html.includes('(50 events loaded)'))
    })

    it('should show "X events" in header when nextToken is not available', async () => {
        mockClient.sendRequest.resolves({
            events: Array.from({ length: 50 }, (_, i) => ({
                EventId: `event-${i}`,
                StackName: 'test-stack',
                Timestamp: new Date(),
                ResourceStatus: 'CREATE_IN_PROGRESS',
            })),
            nextToken: undefined,
        })

        const view = createMockView()
        provider.resolveWebviewView(view as any)
        await provider.showStackEvents('test-stack')

        const html = view.webview.html
        assert.ok(html.includes('(50 events)'))
        assert.ok(!html.includes('(50 events loaded)'))
    })

    it('should show Hook Invocation column when events have hooks', async () => {
        mockClient.sendRequest.resolves({
            events: [
                {
                    EventId: 'event-1',
                    StackName: 'test-stack',
                    Timestamp: new Date(),
                    ResourceStatus: 'CREATE_COMPLETE',
                    HookType: 'AWS::CloudFormation::Hook',
                    HookStatus: 'HOOK_COMPLETE_SUCCEEDED',
                },
            ],
            nextToken: undefined,
        })

        const view = createMockView()
        provider.resolveWebviewView(view as any)
        await provider.showStackEvents('test-stack')

        const html = view.webview.html
        assert.ok(html.includes('Hook Invocation'))
        assert.ok(html.includes('AWS::CloudFormation::Hook'))
        assert.ok(html.includes('HOOK_COMPLETE_SUCCEEDED'))
    })

    it('should render the hook name as a copyable, encoded span', async () => {
        mockClient.sendRequest.resolves({
            events: [
                {
                    EventId: 'event-1',
                    StackName: 'test-stack',
                    Timestamp: new Date(),
                    ResourceStatus: 'CREATE_COMPLETE',
                    HookType: 'Private::Guard::"Check"',
                    HookStatus: 'HOOK_COMPLETE_FAILED',
                },
            ],
            nextToken: undefined,
        })

        const view = createMockView()
        provider.resolveWebviewView(view as any)
        await provider.showStackEvents('test-stack')

        const html = view.webview.html
        assert.ok(
            html.includes(
                '<span class="hook-name" data-hook-name="Private::Guard::&quot;Check&quot;">Private::Guard::&quot;Check&quot;</span> (HOOK_COMPLETE_FAILED)'
            )
        )
        assert.ok(html.includes('navigator.clipboard.writeText(name)'))
    })

    it('should show a hook from a child event on its operation row', async () => {
        mockClient.sendRequest.resolves({
            events: [
                {
                    EventId: 'event-1',
                    StackName: 'test-stack',
                    Timestamp: new Date(),
                    ResourceStatus: 'UPDATE_FAILED',
                    OperationId: 'op-123',
                },
                {
                    EventId: 'event-2',
                    StackName: 'test-stack',
                    Timestamp: new Date(),
                    ResourceStatus: 'UPDATE_IN_PROGRESS',
                    OperationId: 'op-123',
                    HookType: 'Private::Guard::S3Check',
                    HookStatus: 'HOOK_COMPLETE_FAILED',
                },
            ],
            nextToken: undefined,
        })

        const view = createMockView()
        provider.resolveWebviewView(view as any)
        await provider.showStackEvents('test-stack')

        const html = view.webview.html
        const parentRow = html.slice(
            html.indexOf('<tr class="parent-row"'),
            html.indexOf('</tr>', html.indexOf('<tr class="parent-row"'))
        )
        assert.ok(parentRow.includes('UPDATE_FAILED'))
        assert.ok(parentRow.includes('data-hook-name="Private::Guard::S3Check"'))
        assert.ok(parentRow.includes('(HOOK_COMPLETE_FAILED)'))
    })

    it('should not show Hook Invocation column when no hooks present', async () => {
        mockClient.sendRequest.resolves({
            events: [
                {
                    EventId: 'event-1',
                    StackName: 'test-stack',
                    Timestamp: new Date(),
                    ResourceStatus: 'CREATE_COMPLETE',
                },
            ],
            nextToken: undefined,
        })

        const view = createMockView()
        provider.resolveWebviewView(view as any)
        await provider.showStackEvents('test-stack')

        const html = view.webview.html
        assert.ok(!html.includes('Hook Invocation'))
    })

    it('should include operation ID link in events', async () => {
        mockClient.sendRequest.resolves({
            events: [
                {
                    EventId: 'event-1',
                    StackName: 'test-stack',
                    Timestamp: new Date(),
                    ResourceStatus: 'CREATE_COMPLETE',
                    OperationId: 'op-123',
                },
            ],
            nextToken: undefined,
        })

        const view = createMockView()
        provider.resolveWebviewView(view as any)

        await coordinatorCallback({
            stackName: 'test-stack',
            stackArn: 'arn:aws:cloudformation:us-west-2:123456789012:stack/test-stack/xyz-456',
            isChangeSetMode: false,
        })

        const html = view.webview.html
        assert.ok(html.includes('/stacks/operations/info'))
        assert.ok(html.includes('operationId=op-123'))
    })

    it('should not hyperlink operation ID when stackArn is malformed', async () => {
        mockSingleEventWithOperationId()

        const view = createMockView()
        provider.resolveWebviewView(view as any)

        await coordinatorCallback({
            stackName: 'test-stack',
            stackArn: 'not-a-valid-arn',
            isChangeSetMode: false,
        })

        const html = view.webview.html
        assert.ok(html.includes('op-123'))
        assert.ok(!html.includes('href="https://') || !html.includes('operationId=op-123'))
    })

    describe('XSS hardening', () => {
        it('should HTML-encode malicious event fields', async () => {
            mockClient.sendRequest.resolves({
                events: [
                    {
                        EventId: 'event-1',
                        StackName: 'test-stack',
                        Timestamp: new Date(),
                        ResourceStatus: 'CREATE_FAILED',
                        LogicalResourceId: '<img src=x onerror="alert(1)">',
                        ResourceStatusReason: '<script>alert(2)</script>',
                    },
                ],
                nextToken: undefined,
            })

            const view = createMockView()
            provider.resolveWebviewView(view as any)
            await provider.showStackEvents('test-stack')

            const html = view.webview.html
            assert.ok(!html.includes('<img src=x onerror="alert(1)">'), 'raw LogicalResourceId must not be present')
            assert.ok(!html.includes('<script>alert(2)</script>'), 'raw ResourceStatusReason must not be present')
            assert.ok(html.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'), 'LogicalResourceId encoded')
            assert.ok(html.includes('&lt;script&gt;alert(2)&lt;/script&gt;'), 'ResourceStatusReason encoded')
        })

        it('should HTML-encode a malicious stack name', async () => {
            mockClient.sendRequest.resolves({ events: [], nextToken: undefined })

            const view = createMockView()
            provider.resolveWebviewView(view as any)
            await provider.showStackEvents('<svg onload="alert(1)">')

            const html = view.webview.html
            assert.ok(!html.includes('<svg onload="alert(1)">'), 'raw stackName must not be present')
            assert.ok(html.includes('&lt;svg onload=&quot;alert(1)&quot;&gt;'), 'stackName should be entity-encoded')
        })

        it('should set a nonce-based CSP and use no inline handlers', async () => {
            mockSingleEventWithOperationId()

            const view = createMockView()
            provider.resolveWebviewView(view as any)
            await provider.showStackEvents('test-stack')

            const html = view.webview.html
            assert.ok(html.includes('Content-Security-Policy'), 'CSP meta tag should be present')
            assert.ok(html.includes("default-src 'none'"), "CSP should default-src 'none'")
            assert.ok(/script-src 'nonce-[A-Za-z0-9]+'/.test(html), 'CSP should use a script nonce')
            assert.ok(!html.includes('onclick='), 'no inline onclick handlers should remain')
            // The toggle group id is carried on a data attribute instead of an inline handler.
            assert.ok(html.includes('data-group-id='), 'toggle should use a data attribute')
        })
    })
})
