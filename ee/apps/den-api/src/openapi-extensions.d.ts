import type { MiddlewareHandler } from "hono"
import type { DescribeRouteOptions } from "hono-openapi"

declare module "hono-openapi" {
  function describeRoute(spec: DescribeRouteOptions & {
    "x-mcp"?: boolean
    "x-mcp-reason"?: string
  }): MiddlewareHandler
}
