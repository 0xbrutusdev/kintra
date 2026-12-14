/** OpenAPI 3.1 document generated from the shared route table (zod v4 `z.toJSONSchema`). */
import { z } from 'zod';
import { API_ERROR_CODES, API_ERROR_STATUS, API_PREFIX, routes, zApiError, zMeta } from '@kintra/shared';

const isNone = (s: z.ZodType | undefined) => !s || s instanceof z.ZodUndefined;
const js = (s: z.ZodType, io: 'input' | 'output') => {
  try { return z.toJSONSchema(s, { unrepresentable: 'any', io, target: 'draft-2020-12' }) as Record<string, unknown>; } catch { return {}; }
};

export function buildOpenApi(cluster: string): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [name, def] of Object.entries(routes)) {
    const params: unknown[] = [];
    const url = API_PREFIX + def.path.replace(/:([A-Za-z]+)/g, (_, k: string) => { params.push({ name: k, in: 'path', required: true, schema: { type: 'string' } }); return `{${k}}`; });
    if (!isNone(def.query)) {
      const q = js(def.query!, 'input') as { properties?: Record<string, unknown>; required?: string[] };
      for (const [k, schema] of Object.entries(q.properties ?? {})) params.push({ name: k, in: 'query', required: q.required?.includes(k) ?? false, schema });
    }
    if (def.idempotent) params.push({ name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', minLength: 8, maxLength: 128 }, description: 'Same key + same body replays the stored response; same key + different body is rejected.' });
    const op: Record<string, unknown> = {
      operationId: name, summary: def.summary, parameters: params,
      security: def.auth === 'none' ? [] : [{ sessionCookie: [] }],
      'x-kintra-auth': def.auth,
      responses: {
        200: { description: 'Success', headers: { 'x-request-id': { schema: { type: 'string' } } }, content: { 'application/json': { schema: { type: 'object', required: ['data', 'meta'], properties: { data: js(def.response, 'output'), meta: { $ref: '#/components/schemas/Meta' } } } } } },
        default: { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } } },
      },
    };
    if (!isNone(def.body)) op.requestBody = { required: true, content: { 'application/json': { schema: js(def.body!, 'input') } } };
    (paths[url] ??= {})[def.method.toLowerCase()] = op;
  }
  return {
    openapi: '3.1.0',
    info: { title: 'KINTRA API', version: '0.1.0', description: `Generated from the shared route table. Cluster: ${cluster}. Amounts are raw integer strings; prices are X18 fixed-point strings.` },
    servers: [{ url: '/' }],
    paths,
    components: {
      securitySchemes: { sessionCookie: { type: 'apiKey', in: 'cookie', name: 'kintra_session' } },
      schemas: { Meta: js(zMeta, 'output'), ApiError: js(zApiError, 'output') },
    },
    'x-error-codes': Object.fromEntries(API_ERROR_CODES.map((c) => [c, API_ERROR_STATUS[c]])),
  };
}
