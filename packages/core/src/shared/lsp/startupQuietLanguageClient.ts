/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { LanguageClient } from 'vscode-languageclient/node'

/**
 * A `LanguageClient` that doesn't show notifications while `start()` runs. Its messages still go to the output
 * channel. Use it when the caller reports a failed start itself (see `LspLauncher`), so the user gets one
 * notification instead of one per failure step. After `start()` settles, notifications are shown as usual.
 */
export class StartupQuietLanguageClient extends LanguageClient {
    private starting = false

    public override async start(): Promise<void> {
        this.starting = true
        try {
            await super.start()
        } finally {
            this.starting = false
        }
    }

    public override error(message: string, data?: any, showNotification: boolean | 'force' = true): void {
        super.error(message, data, this.starting ? false : showNotification)
    }
}
