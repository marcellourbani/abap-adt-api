import { jest } from "@jest/globals"
import { AdtHTTP } from "../AdtHTTP"
import { AdtDiscoveryResult } from "./discovery"
import {
  resolveRoute,
  KEYWORD_DOCU_PATH,
  getKeywordDocuTopic,
  searchKeywordDocu
} from "./keywordDocuAdt"

const QUERY_RELATION =
  "http://www.sap.com/adt/relations/docu/abap/langu/docu/query"
const DOCU_RELATION = "http://www.sap.com/adt/relations/docu/abap/langu/docu"
const DOCU_ACCEPT = "application/vnd.sap.adt.docu.v1+html,text/html"
const ADT_ROUTE = { kind: "adt", url: KEYWORD_DOCU_PATH } as const
const LEGACY_ROUTE = {
  kind: "legacy",
  url: "https://sap.example.com/sap/public/bc/abap/docu"
} as const

function makeClient() {
  const adtDiscovery = jest.fn<() => Promise<AdtDiscoveryResult[]>>()
  const request = jest
    .fn<(url: string, config?: unknown) => Promise<{ body: string }>>()
    .mockResolvedValue({ body: "<html/>" })

  return {
    adtDiscovery,
    baseURL: "https://sap.example.com",
    client: "100",
    request
  }
}

const asAdtHttp = (client: ReturnType<typeof makeClient>) =>
  client as unknown as AdtHTTP

describe("getKeywordDocuRoute", () => {
  test("prefers the ADT query template when present", async () => {
    const client = makeClient()
    client.adtDiscovery.mockResolvedValue([
      {
        title: "ABAP Language Help",
        collection: [
          {
            href: KEYWORD_DOCU_PATH,
            templateLinks: [
              { rel: QUERY_RELATION, template: `${KEYWORD_DOCU_PATH}{?query}` }
            ]
          },
          {
            href: LEGACY_ROUTE.url,
            templateLinks: [
              { rel: DOCU_RELATION, template: `${LEGACY_ROUTE.url}{?query}` }
            ]
          }
        ]
      }
    ])
    const discovery = await client.adtDiscovery()
    expect(await resolveRoute(asAdtHttp(client), discovery)).toEqual(ADT_ROUTE)
    expect(client.adtDiscovery).toHaveBeenCalledTimes(1)
  })

  test("uses the same-host HTTPS public query route when ADT query is absent", async () => {
    const client = makeClient()
    client.adtDiscovery.mockResolvedValue([
      {
        title: "ABAP Documentation",
        collection: [
          {
            href: LEGACY_ROUTE.url,
            templateLinks: [
              {
                rel: DOCU_RELATION,
                template: `${LEGACY_ROUTE.url}{?sap%2Dlanguage,sap%2Dclient,format,query}`
              }
            ]
          }
        ]
      }
    ])
    expect(
      await resolveRoute(asAdtHttp(client), await client.adtDiscovery())
    ).toEqual(LEGACY_ROUTE)
    expect(
      await resolveRoute(asAdtHttp(client), await client.adtDiscovery())
    ).toEqual(LEGACY_ROUTE)
  })

  test("allows same-host HTTP legacy discovery when the ADT connection uses HTTP", async () => {
    const client = makeClient()
    client.baseURL = "http://sap.example.com:8000"
    client.adtDiscovery.mockResolvedValue([
      {
        title: "ABAP Documentation",
        collection: [
          {
            href: "http://sap.example.com:8000/sap/public/bc/abap/docu",
            templateLinks: [
              {
                rel: DOCU_RELATION,
                template:
                  "http://sap.example.com:8000/sap/public/bc/abap/docu{?sap%2Dlanguage,sap%2Dclient,format,query}"
              }
            ]
          }
        ]
      }
    ])
    const discovery = await client.adtDiscovery()
    expect(await resolveRoute(asAdtHttp(client), discovery)).toEqual({
      kind: "legacy",
      url: "http://sap.example.com:8000/sap/public/bc/abap/docu"
    })
  })

  test("rejects an HTTP fallback when the ADT connection uses HTTPS", async () => {
    const client = makeClient()
    client.adtDiscovery.mockResolvedValue([
      {
        title: "ABAP Documentation",
        collection: [
          {
            href: "http://sap.example.com/sap/public/bc/abap/docu",
            templateLinks: [{ rel: DOCU_RELATION, template: "{?query}" }]
          }
        ]
      }
    ])
    const discovery = await client.adtDiscovery()
    expect(await resolveRoute(asAdtHttp(client), discovery)).toBeUndefined()
  })

  test("ignores a legacy query route on a different host", async () => {
    const client = makeClient()
    client.adtDiscovery.mockResolvedValue([
      {
        title: "ABAP Documentation",
        collection: [
          {
            href: "https://other.example.com/sap/public/bc/abap/docu",
            templateLinks: [{ rel: DOCU_RELATION, template: "{?query}" }]
          }
        ]
      }
    ])
    const discovery = await client.adtDiscovery()
    expect(await resolveRoute(asAdtHttp(client), discovery)).toBeUndefined()
  })

  test("returns undefined when neither search route is discovered", async () => {
    const client = makeClient()
    client.adtDiscovery.mockResolvedValue([
      {
        title: "Other",
        collection: [{ href: KEYWORD_DOCU_PATH, templateLinks: [] }]
      }
    ])
    const discovery = await client.adtDiscovery()
    expect(await resolveRoute(asAdtHttp(client), discovery)).toBeUndefined()
  })
})

describe("documentation requests", () => {
  test("search sends the query with the docu media type", async () => {
    const client = makeClient()
    expect(
      await searchKeywordDocu(
        asAdtHttp(client),
        ADT_ROUTE,
        "LOOP AT itab",
        "EN",
        "X"
      )
    ).toBe("<html/>")
    expect(client.request).toHaveBeenCalledWith(KEYWORD_DOCU_PATH, {
      qs: {
        query: "LOOP AT itab",
        language: "EN",
        format: "eclipse",
        version: "X"
      },
      headers: { Accept: DOCU_ACCEPT }
    })
  })

  test("topic requests send the object id and both language parameters", async () => {
    const client = makeClient()
    await getKeywordDocuTopic(
      asAdtHttp(client),
      ADT_ROUTE,
      "DEMO_TOPIC",
      "DE",
      "5"
    )
    expect(client.request).toHaveBeenCalledWith(KEYWORD_DOCU_PATH, {
      qs: {
        object: "DEMO_TOPIC",
        language: "DE",
        "sap-language": "DE",
        format: "eclipse",
        version: "5"
      },
      headers: { Accept: DOCU_ACCEPT }
    })
  })

  test.each([
    { kind: "adt", err: 406 },
    { kind: "http", status: 406 }
  ])(
    "retries once with any media type after 406 (%o)",
    async (error: { kind: string; err?: number; status?: number }) => {
      const client = makeClient()
      client.request
        .mockRejectedValueOnce(error)
        .mockResolvedValueOnce({ body: "retried" })
      expect(
        await searchKeywordDocu(asAdtHttp(client), ADT_ROUTE, "COND", "EN", "X")
      ).toBe("retried")
      expect(client.request).toHaveBeenCalledTimes(2)
      expect(
        (client.request.mock.calls[1][1] as { headers: unknown }).headers
      ).toEqual({
        Accept: "*/*"
      })
    }
  )

  test("does not retry other failures", async () => {
    const client = makeClient()
    const error = { kind: "adt", err: 500 }
    client.request.mockRejectedValue(error)
    await expect(
      searchKeywordDocu(asAdtHttp(client), ADT_ROUTE, "COND", "EN", "X")
    ).rejects.toBe(error)
    expect(client.request).toHaveBeenCalledTimes(1)
  })

  test("legacy search uses the discovered public URL and SAP client", async () => {
    const client = makeClient()
    await searchKeywordDocu(
      asAdtHttp(client),
      LEGACY_ROUTE,
      "FOR ALL ENTRIES",
      "EN",
      "X"
    )
    expect(client.request).toHaveBeenCalledWith(LEGACY_ROUTE.url, {
      qs: {
        query: "FOR ALL ENTRIES",
        "sap-language": "EN",
        "sap-client": "100",
        format: "eclipse"
      },
      headers: { Accept: "*/*" }
    })
  })

  test("legacy topic fetch carries the originating keyword and topic id", async () => {
    const client = makeClient()
    await getKeywordDocuTopic(
      asAdtHttp(client),
      LEGACY_ROUTE,
      "DEMO_TOPIC",
      "EN",
      "X",
      "LOOP AT"
    )
    expect(client.request).toHaveBeenCalledWith(LEGACY_ROUTE.url, {
      qs: {
        input: "LOOP AT",
        object: "DEMO_TOPIC",
        "sap-language": "EN",
        "sap-client": "100",
        format: "eclipse"
      },
      headers: { Accept: "*/*" }
    })
  })

  test("legacy route rejects unsupported Cloud version and topic without keyword", async () => {
    const client = makeClient()
    expect(() =>
      searchKeywordDocu(asAdtHttp(client), LEGACY_ROUTE, "COND", "EN", "5")
    ).toThrow("only supports Standard ABAP")
    expect(() =>
      getKeywordDocuTopic(
        asAdtHttp(client),
        LEGACY_ROUTE,
        "DEMO_TOPIC",
        "EN",
        "X"
      )
    ).toThrow("provide the original keyword")
    expect(client.request).not.toHaveBeenCalled()
  })
})
