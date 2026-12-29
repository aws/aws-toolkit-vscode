/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import got, { OptionsOfTextResponseBody, RequestError } from 'got'

export async function requestLocalApiWithRetry(
    uri: string,
    options: OptionsOfTextResponseBody,
    shouldRetry: (error: RequestError, attempt: number) => Promise<boolean>
): Promise<void> {
    // Got 11 can reject a startup connection failure while its own retry is still scheduled on Node 24.
    const requestOptions: OptionsOfTextResponseBody = { ...options, retry: { limit: 0 } }
    for (let attempt = 1; ; attempt++) {
        try {
            await got(uri, requestOptions)
            return
        } catch (error) {
            if (!(error instanceof RequestError) || !(await shouldRetry(error, attempt))) {
                throw error
            }
        }
    }
}
