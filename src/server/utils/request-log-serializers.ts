import { FastifyRequest, RouteOptions } from "fastify";

const SECRET_QUERY_PARAMS = /([?&](?:token|resetToken)=)[^&#]*/gi;

export function redactUrlSecrets(url: string): string {
  return url.replace(SECRET_QUERY_PARAMS, "$1[redacted]");
}

// links in emails carry tokens in the query string; request logs must not
export const requestLogSerializers = {
  req: (request: FastifyRequest) => ({
    method: request.method,
    url: redactUrlSecrets(request.url),
    host: request.host,
    remoteAddress: request.ip,
    remotePort: request.socket?.remotePort,
  }),
};

type WithLogSerializers = RouteOptions & {
  logSerializers?: Record<string, (value: never) => unknown>;
};

export function withRequestLogSerializers(routeOptions: RouteOptions): void {
  const route = routeOptions as WithLogSerializers;
  route.logSerializers = { ...requestLogSerializers, ...route.logSerializers };
}
