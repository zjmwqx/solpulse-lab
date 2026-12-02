import type { Provenance, SourceMode } from '../../shared/market'
export type { Provenance, SourceMode } from '../../shared/market'

export interface ResponseInfo {
  sourceMode: SourceMode
  provenance: Provenance[]
  notes?: string[]
}

export async function request<T>(path: string, payload?: unknown, signal?: AbortSignal): Promise<T & ResponseInfo> {
  const response = await fetch(`/api${path}`, {
    signal,
    ...(payload === undefined ? {} : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  })

  const data = await response.json().catch(() => null)
  if (!response.ok || data === null) {
    const message = typeof data?.error === 'string' ? data.error : `Request failed (HTTP ${response.status}).`
    throw new ApiError(message, data?.provenance ? data : undefined)
  }

  return data
}

class ApiError extends Error {
  constructor(message: string, readonly responseInfo?: ResponseInfo) {
    super(message)
  }
}

export function requestError(error: unknown, record: (info: ResponseInfo) => void): string {
  if (error instanceof ApiError && error.responseInfo?.provenance.length) record(error.responseInfo)
  return error instanceof Error ? error.message : 'The request could not be completed.'
}

export function downloadFile(filename: string, text: string, mime: string) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
