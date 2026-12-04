import {
  adtException,
  isAdtError,
  isAuthenticationFailure,
  isHttpError
} from "../AdtException"
import {
  AdtHTTP,
  isHttpClientException,
  Method,
  RequestOptions
} from "../AdtHTTP"

/** Request options for {@link icfRequest} */
export interface IcfRequestOptions {
  method?: Method
  qs?: RequestOptions["qs"]
  headers?: Record<string, string>
  body?: string
}

/** The answer of the service: its HTTP status and the body as received */
export interface IcfResponse {
  status: number
  body: string
}

// same test as joinUrl in EffectHttpClient, which lets such urls replace the
// base
const ABSOLUTE_URL = /^[a-z][a-z\d+\-.]*:\/\//i

/** 401s and everything ADT classifies as an authentication failure */
const isSessionLost = (error: unknown) =>
  isAuthenticationFailure(error) || (isAdtError(error) && error.err === 401)

/**
 * `{ status, body }` for an error the service answered with an HTTP status.
 * Typed guards only: any other error shape is left to the caller as is.
 */
function httpFailure(error: unknown): IcfResponse | undefined {
  if (isAdtError(error) && error.err > 0)
    return { status: error.err, body: error.response?.body ?? "" }
  if (isHttpError(error) && error.status > 0)
    return { status: error.status, body: error.response?.body ?? "" }
  if (isHttpClientException(error) && error.response)
    return { status: error.response.status, body: error.response.body }
  return undefined
}

/**
 * Sends a request to a service of the ADT system other than ADT itself, like
 * a custom ICF handler installed next to ADT, with the session of `h`: the
 * same login, CSRF token, cookies and stateful context as the ADT calls. A
 * lock taken through ADT belongs to that session, so only a service reached
 * with it can work with the same lock handle.
 *
 * Every answer the service gives resolves to `{ status, body }`, so callers
 * can parse envelopes ADT does not know (JSON, plain text). Authentication
 * failures keep throwing: ADT could not re-establish the session, and a dead
 * session must not read as an answer from the service. A call without an
 * HTTP answer rejects like `AdtHTTP.request`.
 *
 * Only paths on the ADT system are accepted, as the request carries the
 * session's credentials and cookies. The session mode is the client's
 * (`stateful` to run in the stateful session).
 *
 * @param url path on the ADT system, like /sap/bc/zadt_api/v1/probe
 * @param options method, query string, headers and body
 */
export async function icfRequest(
  h: AdtHTTP,
  url: string,
  options: IcfRequestOptions = {}
): Promise<IcfResponse> {
  if (ABSOLUTE_URL.test(url))
    throw adtException(
      "icfRequest: the url must be a path on the ADT system"
    )
  try {
    const response = await h.request(url, options)
    return { status: response.status, body: response.body }
  } catch (error) {
    if (isSessionLost(error)) throw error
    const failed = httpFailure(error)
    if (failed) return failed
    throw error
  }
}
