/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0 fort
 */

import {
    LocalFetcher,
    NotificationFetcher,
    NotificationsController,
    RemoteFetcher,
} from '../../notifications/controller'
import { NotificationsNode } from '../../notifications/panelNode'
import { RuleEngine } from '../../notifications/rules'
import {
    defaultNotificationsState,
    Notifications,
    NotificationsState,
    NotificationType,
    RuleContext,
} from '../../notifications/types'
import globals from '../../shared/extensionGlobals'
import assert from 'assert'
import { VSCODE_EXTENSION_ID } from '../../shared/extensions'
import sinon from 'sinon'
import { globalKey } from '../../shared/globalState'

describe('Notifications Integration Test', function () {
    const storageKey = 'aws.notifications.test' as globalKey
    let fetcher: LocalFetcher
    let panelNode: NotificationsNode

    function getRuleContext(connected: boolean): RuleContext {
        const authState = connected ? 'connected' : 'notConnected'

        return {
            ideVersion: '1.83.0',
            extensionVersion: '1.20.0',
            os: 'LINUX',
            computeEnv: 'local',
            authTypes: ['builderId'],
            authRegions: ['us-east-2'],
            authStates: [authState],
            authScopes: ['codewhisperer:completions', 'codewhisperer:analysis'],
            activeExtensions: [VSCODE_EXTENSION_ID.amazonq],
        }
    }

    function getController(connected: boolean, source: NotificationFetcher = fetcher) {
        const ruleContext = getRuleContext(connected)

        return new NotificationsController(panelNode, async () => ruleContext, source, storageKey)
    }

    beforeEach(async function () {
        panelNode = NotificationsNode.instance
        // Paths are relative to the running extension's root folder.
        fetcher = new LocalFetcher(
            '../core/src/testInteg/notifications/resources/startup/1.x.json',
            '../core/src/testInteg/notifications/resources/emergency/1.x.json'
        )
    })

    // Clear all global states after each test
    afterEach(async function () {
        await globals.globalState.update(storageKey, undefined)
    })

    it('Serves well-formed notifications on the integ channel', async function () {
        // The channel is shared for trying out notifications, so its contents vary.
        const remoteFetcher = new RemoteFetcher(
            'https://idetoolkits-hostedfiles.amazonaws.com/Notifications/integ/VSCode/startup/1.x.json',
            'https://idetoolkits-hostedfiles.amazonaws.com/Notifications/integ/VSCode/emergency/1.x.json'
        )
        const ruleEngine = new RuleEngine(getRuleContext(true))
        const categories: NotificationType[] = ['startUp', 'emergency']

        for (const category of categories) {
            const { content } = await remoteFetcher.fetch(category)
            assert.ok(content, `No content for ${category}`)

            const payload: Notifications = JSON.parse(content)
            assert.strictEqual(payload.schemaVersion, '1.x')
            assert.ok(Array.isArray(payload.notifications), `No notifications array for ${category}`)

            for (const n of payload.notifications) {
                assert.ok(n.id, `Missing id in ${category}`)
                assert.ok(n.displayIf?.extensionId, `Missing displayIf.extensionId: ${n.id}`)
                assert.ok(n.uiRenderInstructions?.content?.['en-US']?.title, `Missing title: ${n.id}`)
                assert.ok(['toast', 'modal'].includes(n.uiRenderInstructions.onReceive), `Bad onReceive: ${n.id}`)
                assert.ok(
                    ['modal', 'openTextDocument', 'openUrl'].includes(n.uiRenderInstructions.onClick?.type),
                    `Bad onClick: ${n.id}`
                )
                assert.doesNotThrow(() => ruleEngine.shouldDisplayNotification(n), `Bad criteria: ${n.id}`)
            }
        }
    })

    it('Receive notifications polling from endpoint', async function () {
        const controller = getController(true)

        await controller.pollForStartUp()
        await controller.pollForEmergencies()

        // Verify that notifications are stored in the state
        const state = globals.globalState.get<NotificationsState>(controller.storageKey)
        assert.ok(state, 'State should be defined')
        assert.ok(state.startUp.payload?.notifications, 'StartUp received')
        assert.strictEqual(
            state?.startUp.payload?.notifications.length,
            2,
            'There should be 2 startup notifications stored'
        )
        assert.ok(state?.emergency.payload?.notifications, 'Emergency received')
        assert.strictEqual(
            state?.emergency.payload?.notifications.length,
            2,
            'There should be 2 emergency notifications stored'
        )
    })

    it('Display notification according to criterias', async function () {
        const controller = getController(false)
        await controller.pollForEmergencies()

        // Verify that only the not authed notification is displayed
        const displayedNotifications = panelNode.emergencyNotifications
        assert.strictEqual(displayedNotifications.length, 1, 'Only one notification displayed"')
        assert.strictEqual(
            displayedNotifications[0].id,
            'emergency1',
            'The displayed notification have the ID "emergency1"'
        )
    })

    it('Should trigger onReceive only for newly received notifications', async function () {
        const onReceiveSpy = sinon.spy(panelNode, 'onReceiveNotifications')

        // Simulate already having received the first startup notification
        const { content } = await fetcher.fetch('startUp')
        assert.ok(content, 'StartUp fixture should be readable')
        const payload: Notifications = JSON.parse(content)
        await globals.globalState.update(storageKey, {
            ...defaultNotificationsState(),
            startUp: { payload: { ...payload, notifications: [payload.notifications[0]] } },
        })

        await getController(true).pollForStartUp()

        assert.ok(onReceiveSpy.calledOnce, 'only one batch of new notifications received')
        assert.deepStrictEqual(
            onReceiveSpy.args[0][0].map((n) => n.id),
            ['startup2']
        )

        onReceiveSpy.restore()
    })
})
