/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import * as sinon from 'sinon'
import assert from 'assert'
import { promises as fs } from 'fs' // eslint-disable-line no-restricted-imports
import * as hyperpodMappingUtils from '../../../../awsService/sagemaker/detached-server/hyperpodMappingUtils'

describe('hyperpodMappingUtils', () => {
    let readStub: sinon.SinonStub
    let writeStub: sinon.SinonStub
    let renameStub: sinon.SinonStub

    // `fs.promises` is shared by the whole extension host, so only calls on the mapping file (and its temp
    // files, which share its path as a prefix) are stubbed. Other callers reach the real `fs`.
    const mappingFile = sinon.match(
        (p: unknown) => typeof p === 'string' && p.startsWith(hyperpodMappingUtils.hyperpodMappingFilePath)
    )

    beforeEach(() => {
        readStub = (sinon.stub(fs, 'readFile').callThrough() as sinon.SinonStub).withArgs(mappingFile)
        writeStub = (sinon.stub(fs, 'writeFile').callThrough() as sinon.SinonStub).withArgs(mappingFile).resolves()
        renameStub = (sinon.stub(fs, 'rename').callThrough() as sinon.SinonStub).withArgs(mappingFile).resolves()
    })

    afterEach(() => {
        sinon.restore()
    })

    function givenMapping(mapping: hyperpodMappingUtils.HyperpodMappings) {
        readStub.resolves(JSON.stringify(mapping))
    }

    describe('createConnectionKey', () => {
        it('creates key from workspace, namespace, and cluster', () => {
            const key = hyperpodMappingUtils.createConnectionKey('myspace', 'default', 'mycluster')
            assert.strictEqual(key, 'myspace:default:mycluster')
        })

        it('throws if any parameter contains a colon', () => {
            assert.throws(() => hyperpodMappingUtils.createConnectionKey('my:space', 'default', 'cluster'))
            assert.throws(() => hyperpodMappingUtils.createConnectionKey('space', 'de:fault', 'cluster'))
            assert.throws(() => hyperpodMappingUtils.createConnectionKey('space', 'default', 'cl:uster'))
        })
    })

    const freshMapping = {
        deepLink: {
            'ws:ns:cluster': {
                requests: {
                    'initial-connection': {
                        sessionId: 'sess-1',
                        url: 'wss://example.com',
                        token: 'tok-1',
                        status: 'fresh' as const,
                    },
                },
            },
        },
    }

    describe('getHyperpodFreshEntry', () => {
        it('returns fresh entry and marks consumed', async () => {
            givenMapping(freshMapping)

            const entry = await hyperpodMappingUtils.getHyperpodFreshEntry('ws:ns:cluster')
            assert.strictEqual(entry?.sessionId, 'sess-1')
            assert.strictEqual(entry?.url, 'wss://example.com')
            assert.strictEqual(entry?.token, 'tok-1')
            assert(writeStub.calledOnce)
        })

        it('checks initial-connection first regardless of requestId', async () => {
            givenMapping(freshMapping)

            const entry = await hyperpodMappingUtils.getHyperpodFreshEntry('ws:ns:cluster', '1234567890')
            assert.strictEqual(entry?.sessionId, 'sess-1')
        })

        it('returns undefined when no deepLink section exists', async () => {
            givenMapping({})
            const entry = await hyperpodMappingUtils.getHyperpodFreshEntry('ws:ns:cluster')
            assert.strictEqual(entry, undefined)
        })

        it('returns undefined when entry is consumed', async () => {
            givenMapping({
                deepLink: {
                    'ws:ns:cluster': {
                        requests: {
                            'initial-connection': {
                                sessionId: 'sess-1',
                                url: 'wss://example.com',
                                token: 'tok-1',
                                status: 'consumed',
                            },
                        },
                    },
                },
            })

            const entry = await hyperpodMappingUtils.getHyperpodFreshEntry('ws:ns:cluster')
            assert.strictEqual(entry, undefined)
        })
    })

    describe('markHyperpodConsumed', () => {
        it('sets status to consumed and writes', async () => {
            const mapping = {
                deepLink: {
                    'ws:ns:cluster': {
                        requests: {
                            'initial-connection': {
                                sessionId: 'sess-1',
                                url: 'wss://example.com',
                                token: 'tok-1',
                                status: 'fresh' as const,
                            },
                        },
                    },
                },
            }
            givenMapping(mapping)

            await hyperpodMappingUtils.markHyperpodConsumed('ws:ns:cluster', 'initial-connection')

            assert(writeStub.calledOnce)
            const [tempPath, json] = writeStub.firstCall.args
            const written = JSON.parse(json)
            assert.strictEqual(written.deepLink['ws:ns:cluster'].requests['initial-connection'].status, 'consumed')
            assert(renameStub.calledOnceWithExactly(tempPath, hyperpodMappingUtils.hyperpodMappingFilePath))
        })

        it('does nothing when entry does not exist', async () => {
            givenMapping({ deepLink: {} })
            await hyperpodMappingUtils.markHyperpodConsumed('ws:ns:cluster')
            assert(writeStub.notCalled)
        })
    })

    describe('getHyperpodRequestStatus', () => {
        it('returns fresh when entry is fresh', async () => {
            givenMapping({
                deepLink: {
                    'ws:ns:cluster': {
                        requests: {
                            'initial-connection': { sessionId: '', url: '', token: '', status: 'fresh' },
                        },
                    },
                },
            })

            const status = await hyperpodMappingUtils.getHyperpodRequestStatus('ws:ns:cluster')
            assert.strictEqual(status, 'fresh')
        })

        it('returns not-started when no entry exists', async () => {
            givenMapping({})
            const status = await hyperpodMappingUtils.getHyperpodRequestStatus('ws:ns:cluster')
            assert.strictEqual(status, 'not-started')
        })
    })
})
