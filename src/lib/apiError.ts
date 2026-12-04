export type ApiFailureKind = 'http' | 'network' | 'timeout' | 'canceled' | 'response'

/** Displayable request failure. Deliberately contains no config, headers or payload. */
export class ApiRequestError extends Error {
  constructor(
    message: string,
    public readonly endpoint: string,
    public readonly kind: ApiFailureKind,
    public readonly status?: number,
  ) {
    super(message)
    this.name = 'ApiRequestError'
  }
}
