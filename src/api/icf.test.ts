import { ADTClient } from "../AdtClient"
import {
  AdtErrorException,
  AdtSessionFailure,
  fromException,
  isAdtError,
  isAdtSessionFailure,
  isCsrfError,
  isHttpError
} from "../AdtException"
import {
  AdtHTTP,
  HttpClient,
  HttpClientException,
  HttpClientOptions,
  HttpClientResponse,
  session_types
} from "../AdtHTTP"
import { icfRequest } from "./icf"

function fakeHttp(
  impl: (url: string) => Promise<HttpClientResponse>
): AdtHTTP {
  return {
    request: async (url: string) => impl(url)
  } as unknown as AdtHTTP
}

const response = (
  body: string,
  headers: Record<string, string | string[]> = {
    "x-csrf-token": "TOKEN"
  }
): HttpClientResponse => ({ status: 200, statusText: "OK", body, headers })

const isLogin = (o: HttpClientOptions) =>
  `${o.url}`.includes("/compatibility/graph")

const httpFailure = (status: number, body = "") =>
  new HttpClientException(
    `Request failed with status code ${status}`,
    status === 401 ? "ERR_BAD_REQUEST" : "ERR_BAD_RESPONSE",
    status,
    undefined,
    { url: "" },
    { body, status, statusText: "x", headers: {} }
  )

/** a real AdtHTTP on a fake transport: the login succeeds, `answer` handles the rest */
const connected = async (
  answer: (o: HttpClientOptions) => Promise<HttpClientResponse>
) => {
  const h = new AdtHTTP(
    { request: async o => (isLogin(o) ? response("") : answer(o)) },
    "user",
    "pass",
    "100",
    "EN"
  )
  await h.login()
  return h
}

async function expectRejection(
  p: Promise<unknown>,
  matches: (e: unknown) => boolean
) {
  try {
    await p
  } catch (e) {
    expect(matches(e)).toBe(true)
    return
  }
  fail("expected the request to reject")
}

test("icfRequest returns status and body on success", async () => {
  const h = fakeHttp(async () => ({
    status: 200,
    statusText: "OK",
    body: '{"ok":true}',
    headers: {}
  }))
  const res = await icfRequest(h, "/sap/bc/zadt_api/v1/probe", {
    method: "GET"
  })
  expect(res).toEqual({ status: 200, body: '{"ok":true}' })
})

test("icfRequest returns status and body for AdtError with response", async () => {
  const h = fakeHttp(async () => {
    throw AdtErrorException.create(
      {
        status: 400,
        statusText: "Bad Request",
        body: '{"message":"lock required"}',
        headers: { "content-type": "application/json" }
      },
      {}
    )
  })
  const res = await icfRequest(
    h,
    "/sap/bc/zadt_api/v1/programs/X/textelements/symbols",
    { method: "POST", body: "{}" }
  )
  expect(res.status).toBe(400)
  expect(res.body).toContain("lock required")
})

test("icfRequest rethrows CSRF errors", async () => {
  const csrf = fromException(
    new HttpClientException(
      "Request failed with status code 400",
      "ERR_BAD_REQUEST",
      400,
      undefined,
      { url: "" },
      {
        body: "Session timed out",
        status: 400,
        statusText: "Bad Request",
        headers: { "content-type": "text/plain" }
      }
    )
  )
  expect(isCsrfError(csrf)).toBe(true)

  const h = fakeHttp(async () => {
    throw csrf
  })
  try {
    await icfRequest(h, "/sap/bc/zadt_api/v1/probe", { method: "GET" })
    fail("expected CSRF error")
  } catch (e) {
    expect(isCsrfError(e)).toBe(true)
  }
})

test("icfRequest returns the body of a non-ADT JSON error", async () => {
  const h = await connected(async () => {
    throw httpFailure(400, '{"message":"lock required"}')
  })
  const res = await icfRequest(h, "/sap/bc/zadt_api/v1/x", {
    method: "POST",
    body: "{}"
  })
  expect(res).toEqual({ status: 400, body: '{"message":"lock required"}' })
})

test("icfRequest returns an empty body for an HTTP error without one", async () => {
  const h = await connected(async () => {
    throw httpFailure(404)
  })
  const res = await icfRequest(h, "/sap/bc/zadt_api/v1/x")
  expect(res).toEqual({ status: 404, body: "" })
})

test("icfRequest rethrows a 401 ADT could not recover from", async () => {
  const h = await connected(async () => {
    throw httpFailure(401)
  })
  await expectRejection(
    icfRequest(h, "/sap/bc/zadt_api/v1/x"),
    isHttpError
  )
})

test("icfRequest rethrows a 401 in stateful mode instead of replaying", async () => {
  let calls = 0
  const h = await connected(async () => {
    calls++
    throw httpFailure(401)
  })
  h.stateful = session_types.stateful
  await expectRejection(
    icfRequest(h, "/sap/bc/zadt_api/v1/x", { method: "POST", body: "{}" }),
    isHttpError
  )
  expect(calls).toBe(1)
})

test("icfRequest rethrows a 401 an ADT exception body is not a login error for", async () => {
  // a transport may return error responses instead of throwing; the ADT
  // exception parsed from the body is not an AdtHttpException, so ADT's own
  // login retry does not catch it
  const h = await connected(async () => ({
    status: 401,
    statusText: "Unauthorized",
    body:
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<exc:exception xmlns:exc="http://www.sap.com/abapxml/types/communicationframework/100">' +
      '<exc:type id="UNAUTHORIZED"/>' +
      "<exc:message>Session no longer valid</exc:message>" +
      "</exc:exception>",
    headers: {}
  }))
  await expectRejection(icfRequest(h, "/sap/bc/zadt_api/v1/x"), isAdtError)
})

test("icfRequest rethrows session failures of external cookie sessions", async () => {
  const h = fakeHttp(async () => {
    throw new AdtSessionFailure("expired", true, fromException(httpFailure(401)))
  })
  await expectRejection(
    icfRequest(h, "/sap/bc/zadt_api/v1/x"),
    isAdtSessionFailure
  )
})

test("icfRequest rejects absolute URLs before sending anything", async () => {
  let sent = 0
  const h = await connected(async () => {
    sent++
    return response("")
  })
  // such a url would replace the base and receive the session's
  // credentials and cookies
  await expectRejection(
    icfRequest(h, "https://other-host.example/steal"),
    isAdtError
  )
  expect(sent).toBe(0)
  await icfRequest(h, "/sap/bc/zadt_api/v1/x")
  expect(sent).toBe(1)
})

test("icfRequest runs in the ADT client's stateful session", async () => {
  let sent: HttpClientOptions | undefined
  const request = async (o: HttpClientOptions) => {
    if (isLogin(o))
      return response("", {
        "x-csrf-token": "TOKEN",
        "set-cookie": ["SAP_CONTEXTID=CTX1; path=/"]
      })
    sent = o
    return response("", { "set-cookie": ["SAP_CONTEXTID=CTX2; path=/"] })
  }
  const h = new AdtHTTP({ request }, "user", "pass", "100", "EN")
  await h.login()
  h.stateful = session_types.stateful

  await icfRequest(h, "/sap/bc/zadt_api/v1/x", { method: "POST", body: "{}" })

  const sentHeaders: Record<string, unknown> = sent?.headers ?? {}
  const header = (name: string) => {
    const key = Object.keys(sentHeaders).find(
      k => k.toLowerCase() === name
    )
    return key ? `${sentHeaders[key]}` : ""
  }
  // the dialog session ADT's login established: stateful flag and context
  expect(header("x-sap-adt-sessiontype")).toBe("stateful")
  expect(header("cookie")).toContain("CTX1")
  // a context rotated by the service is kept for the following ADT calls
  expect(h.session.cookieHeader()).toContain("CTX2")
  expect(h.session.cookieHeader()).not.toContain("CTX1")
})

test("icfRequest rejects when the transport fails without a response", async () => {
  const h = await connected(async () => {
    throw new HttpClientException(
      "connect ECONNREFUSED",
      "ECONNREFUSED",
      undefined,
      undefined,
      { url: "" },
      undefined
    )
  })
  await expectRejection(icfRequest(h, "/sap/bc/zadt_api/v1/x"), isHttpError)
})

test("ADTClient.icfRequest logs in as the client and sends the request", async () => {
  const urls: string[] = []
  const request = async (o: HttpClientOptions) => {
    urls.push(`${o.url}`)
    return response('{"ok":true}')
  }
  const client = new ADTClient({ request }, "user", "pass")

  const res = await client.icfRequest("/sap/bc/zadt_api/v1/probe")

  expect(res).toEqual({ status: 200, body: '{"ok":true}' })
  // the login ADT performs first, then the request itself
  expect(urls).toEqual(["/sap/bc/adt/compatibility/graph", "/sap/bc/zadt_api/v1/probe"])
})
