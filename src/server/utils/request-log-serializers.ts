import { FastifyReply, FastifyRequest } from "fastify";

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

// Fastify merges a logger instance's `serializers` into every request logger, 404s included
export function withRequestLogSerializers<T extends object>(
  logger: T,
): T & { serializers: typeof requestLogSerializers } {
  return Object.assign(logger, { serializers: requestLogSerializers });
}

export function notFoundHandler(request: FastifyRequest, reply: FastifyReply) {
  const message = `Route ${request.method}:${redactUrlSecrets(request.url)} not found`;
  request.log.info(message);
  return reply
    .status(404)
    .send({ message, error: "Not Found", statusCode: 404 });
}
