/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import * as http from 'http'
import * as sinon from 'sinon'
import assert from 'assert'
import { handleGetHyperpodSessionAsync } from '../../../../../awsService/sagemaker/detached-server/routes/getHyperpodSessionAsync'
import * as hyperpodMappingUtils from '../../../../../awsService/sagemaker/detached-server/hyperpodMappingUtils'
import * as utils from '../../../../../awsService/sagemaker/detached-server/utils'

describe('handleGetHyperpodSessionAsync', () => {
    let resWriteHead: sinon.SinonSpy
    let resEnd: sinon.SinonSpy
    let req: Partial<http.IncomingMessage>
    let res: Partial<http.ServerResponse>
    let getFreshEntryStub: sinon.SinonStub
    let getStatusStub: sinon.SinonStub

    beforeEach(() => {
        resWriteHead = sinon.spy()
        resEnd = sinon.spy()
        res = { writeHead: resWriteHead, end: resEnd }
        getFreshEntryStub = sinon.stub(hyperpodMappingUtils, 'getHyperpodFreshEntry')
        getStatusStub = sinon.stub(hyperpodMappingUtils, 'getHyperpodRequestStatus')
    })

    afterEach(() => {
        sinon.restore()
    })

    it('returns 400 when connection_key is missing', async () => {
        req = { url: '/get_hyperpod_session_async' }
        await handleGetHyperpodSessionAsync(req as http.IncomingMessage, res as http.ServerResponse)

        assert(resWriteHead.calledWith(400))
        assert(resEnd.calledWith(sinon.match('Missing required query parameter')))
    })

    it('returns 200 with session data when fresh entry exists', async () => {
        req = { url: '/get_hyperpod_session_async?connection_key=ws:ns:cluster&request_id=123' }
        getFreshEntryStub.resolves({
            sessionId: 'sess-1',
            url: 'wss://ssmmessages.us-east-2.amazonaws.com/session',
            token: 'tok-1',
        })

        await handleGetHyperpodSessionAsync(req as http.IncomingMessage, res as http.ServerResponse)

        assert(resWriteHead.calledWith(200, { 'Content-Type': 'application/json' }))
        const body = JSON.parse(resEnd.firstCall.args[0])
        assert.strictEqual(body.SessionId, 'sess-1')
        assert.strictEqual(body.StreamUrl, 'wss://ssmmessages.us-east-2.amazonaws.com/session')
        assert.strictEqual(body.TokenValue, 'tok-1')
    })

    it('returns 204 when status is pending', async () => {
        req = { url: '/get_hyperpod_session_async?connection_key=ws:ns:cluster&request_id=123' }
        getFreshEntryStub.resolves(undefined)
        getStatusStub.resolves('pending')

        await handleGetHyperpodSessionAsync(req as http.IncomingMessage, res as http.ServerResponse)

        assert(resWriteHead.calledWith(204))
    })

    it('triggers browser reconnection when status is not-started and refreshUrl available', async () => {
        req = { url: '/get_hyperpod_session_async?connection_key=trigger:ns:cluster&request_id=123' }
        getFreshEntryStub.resolves(undefined)
        getStatusStub.resolves('not-started')
        sinon.stub(hyperpodMappingUtils, 'readHyperpodMapping').resolves({
            localCredential: {
                'trigger:ns:cluster': {
                    namespace: 'ns',
                    clusterArn: 'arn:aws:eks:us-west-2:123:cluster/cluster',
                    clusterName: 'cluster',
                    refreshUrl: 'https://studio-d-abc123.studio.us-west-2.sagemaker.aws/spaces/ws',
                },
            },
        })
        sinon.stub(utils, 'readServerInfo').resolves({ port: 9999, pid: 1234 })
        const openStub = sinon.stub(utils, 'open').resolves()

        await handleGetHyperpodSessionAsync(req as http.IncomingMessage, res as http.ServerResponse)

        assert(resWriteHead.calledWith(202))
        assert(openStub.calledOnce)
        const openedUrl = openStub.firstCall.args[0]
        assert(openedUrl.includes('reconnect_callback_url'))
        assert(openedUrl.includes('reconnect_request_id'))
        assert(openedUrl.includes('connection_identifier'))
    })

    it('returns 202 when status is consumed and no refreshUrl', async () => {
        req = { url: '/get_hyperpod_session_async?connection_key=ws:ns:cluster&request_id=123' }
        getFreshEntryStub.resolves(undefined)
        getStatusStub.resolves('consumed')
        sinon.stub(hyperpodMappingUtils, 'readHyperpodMapping').resolves({
            localCredential: {
                'ws:ns:cluster': {
                    namespace: 'ns',
                    clusterArn: 'arn:aws:eks:us-west-2:123:cluster/cluster',
                    clusterName: 'cluster',
                },
            },
        })

        await handleGetHyperpodSessionAsync(req as http.IncomingMessage, res as http.ServerResponse)

        assert(resWriteHead.calledWith(202))
    })

    it('returns 500 on unexpected error', async () => {
        req = { url: '/get_hyperpod_session_async?connection_key=ws:ns:cluster&request_id=123' }
        getFreshEntryStub.rejects(new Error('disk failure'))

        await handleGetHyperpodSessionAsync(req as http.IncomingMessage, res as http.ServerResponse)

        assert(resWriteHead.calledWith(500))
    })

    it('uses initial-connection as default requestId', async () => {
        req = { url: '/get_hyperpod_session_async?connection_key=other:ns:cluster' }
        getFreshEntryStub.resolves({
            sessionId: 'sess-1',
            url: 'wss://example.com',
            token: 'tok-1',
        })

        await handleGetHyperpodSessionAsync(req as http.IncomingMessage, res as http.ServerResponse)

        assert(getFreshEntryStub.calledWith('other:ns:cluster', 'initial-connection'))
    })

    describe('isValidReconnectUrl (via triggerBrowserReconnectionAsync)', () => {
        beforeEach(() => {
            getFreshEntryStub.resolves(undefined)
            getStatusStub.resolves('consumed')
        })

        it('rejects http:// URLs pointing to non-localhost hosts', async () => {
            req = { url: '/get_hyperpod_session_async?connection_key=ws:ns:cluster&request_id=123' }
            sinon.stub(hyperpodMappingUtils, 'readHyperpodMapping').resolves({
                localCredential: {
                    'ws:ns:cluster': {
                        namespace: 'ns',
                        clusterArn: 'arn:aws:eks:us-west-2:123:cluster/cluster',
                        clusterName: 'cluster',
                        refreshUrl: 'http://evil.com/steal',
                    },
                },
            })

            await handleGetHyperpodSessionAsync(req as http.IncomingMessage, res as http.ServerResponse)

            assert(resWriteHead.calledWith(400))
            assert(resEnd.calledWith('Invalid reconnection URL.'))
        })

        it('rejects https:// URLs with non-SageMaker hostnames', async () => {
            req = { url: '/get_hyperpod_session_async?connection_key=ws:ns:cluster&request_id=123' }
            sinon.stub(hyperpodMappingUtils, 'readHyperpodMapping').resolves({
                localCredential: {
                    'ws:ns:cluster': {
                        namespace: 'ns',
                        clusterArn: 'arn:aws:eks:us-west-2:123:cluster/cluster',
                        clusterName: 'cluster',
                        refreshUrl: 'https://evil.sagemaker.aws.attacker.com/phish',
                    },
                },
            })

            await handleGetHyperpodSessionAsync(req as http.IncomingMessage, res as http.ServerResponse)

            assert(resWriteHead.calledWith(400))
        })

        it('rejects javascript: protocol URLs', async () => {
            req = { url: '/get_hyperpod_session_async?connection_key=ws:ns:cluster&request_id=123' }
            sinon.stub(hyperpodMappingUtils, 'readHyperpodMapping').resolves({
                localCredential: {
                    'ws:ns:cluster': {
                        namespace: 'ns',
                        clusterArn: 'arn:aws:eks:us-west-2:123:cluster/cluster',
                        clusterName: 'cluster',
                        refreshUrl: 'javascript:alert(1)',
                    },
                },
            })

            await handleGetHyperpodSessionAsync(req as http.IncomingMessage, res as http.ServerResponse)

            assert(resWriteHead.calledWith(400))
        })

        it('rejects ftp:// protocol URLs', async () => {
            req = { url: '/get_hyperpod_session_async?connection_key=ws:ns:cluster&request_id=123' }
            sinon.stub(hyperpodMappingUtils, 'readHyperpodMapping').resolves({
                localCredential: {
                    'ws:ns:cluster': {
                        namespace: 'ns',
                        clusterArn: 'arn:aws:eks:us-west-2:123:cluster/cluster',
                        clusterName: 'cluster',
                        refreshUrl: 'ftp://localhost/file',
                    },
                },
            })

            await handleGetHyperpodSessionAsync(req as http.IncomingMessage, res as http.ServerResponse)

            assert(resWriteHead.calledWith(400))
        })

        it('accepts valid https://*.sagemaker.aws URLs', async () => {
            req = { url: '/get_hyperpod_session_async?connection_key=ws:ns:cluster&request_id=123' }
            sinon.stub(hyperpodMappingUtils, 'readHyperpodMapping').resolves({
                localCredential: {
                    'ws:ns:cluster': {
                        namespace: 'ns',
                        clusterArn: 'arn:aws:eks:us-west-2:123:cluster/cluster',
                        clusterName: 'cluster',
                        refreshUrl: 'https://studio-d-abc123.studio.us-west-2.sagemaker.aws/hyperPod/clusters/c1/ws1',
                    },
                },
            })
            sinon.stub(utils, 'readServerInfo').resolves({ port: 9999, pid: 1234 })
            sinon.stub(utils, 'open').resolves()

            await handleGetHyperpodSessionAsync(req as http.IncomingMessage, res as http.ServerResponse)

            // 202 = browser reconnection initiated (not 400)
            assert(resWriteHead.calledWith(202))
        })

        for (const [i, refreshUrl] of [
            'https://studio.us-east-1.sagemaker.aws/$(calc)',
            'https://studio.us-east-1.sagemaker.aws/`calc`',
            'https://studio.us-east-1.sagemaker.aws/x"; calc; "',
            'https://studio.us-east-1.sagemaker.aws/x?a=$(calc)',
            'https://studio.us-east-1.sagemaker.aws/x?a=b',
            'https://studio.us-east-1.sagemaker.aws/x#$(calc)',
        ].entries()) {
            it(`rejects and does not open ${refreshUrl}`, async () => {
                // Unique key: pendingBrowserReconnects is module state shared across tests.
                const key = `inj${i}:ns:cluster`
                req = { url: `/get_hyperpod_session_async?connection_key=${encodeURIComponent(key)}&request_id=123` }
                sinon.stub(hyperpodMappingUtils, 'readHyperpodMapping').resolves({
                    localCredential: {
                        [key]: {
                            namespace: 'ns',
                            clusterArn: 'arn:aws:eks:us-west-2:123:cluster/cluster',
                            clusterName: 'cluster',
                            refreshUrl,
                        },
                    },
                })
                const openStub = sinon.stub(utils, 'open').resolves()

                await handleGetHyperpodSessionAsync(req as http.IncomingMessage, res as http.ServerResponse)

                assert(resWriteHead.calledWith(400))
                assert(openStub.notCalled)
            })
        }

        it('accepts http://localhost URLs', async () => {
            req = { url: '/get_hyperpod_session_async?connection_key=ws:ns:cluster&request_id=123' }
            sinon.stub(hyperpodMappingUtils, 'readHyperpodMapping').resolves({
                localCredential: {
                    'ws:ns:cluster': {
                        namespace: 'ns',
                        clusterArn: 'arn:aws:eks:us-west-2:123:cluster/cluster',
                        clusterName: 'cluster',
                        refreshUrl: 'http://localhost:4011/hyperPod/clusters/c1/ws1',
                    },
                },
            })
            sinon.stub(utils, 'readServerInfo').resolves({ port: 9999, pid: 1234 })
            sinon.stub(utils, 'open').resolves()

            await handleGetHyperpodSessionAsync(req as http.IncomingMessage, res as http.ServerResponse)

            assert(resWriteHead.calledWith(202))
        })
    })
})
