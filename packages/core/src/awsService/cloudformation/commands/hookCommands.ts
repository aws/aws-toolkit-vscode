/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { commands, Disposable } from 'vscode'
import { commandKey } from '../utils'
import { HooksManager } from '../hooks/hooksManager'
import { HooksNode } from '../explorer/nodes/hooksNode'

export function refreshHooksCommand(hooksManager: HooksManager): Disposable {
    return commands.registerCommand(commandKey('hooks.refresh'), async () => {
        await hooksManager.refresh()
    })
}

export function loadMoreHooksCommand(hooksManager: HooksManager): Disposable {
    return commands.registerCommand(commandKey('api.loadMoreHooks'), async (node?: HooksNode) => {
        if (node) {
            await node.loadMoreHooks()
        } else {
            await hooksManager.loadMore()
        }
    })
}
