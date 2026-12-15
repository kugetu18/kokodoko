// 生の出力を JsonSchema の部分集合で厳密に検査する（余分なキー・欠けたキー・型違い）。
import type { JsonSchema } from '@/lib/llm/types';

/** 違反の一覧（空なら適合）。path は '$.spots[0].id' の形。 */
export function checkSchema(value: unknown, schema: JsonSchema, path = '$'): string[] {
  switch (schema.type) {
    case 'string':
      return typeof value === 'string' ? [] : [`${path}: string ではありません`];
    case 'boolean':
      return typeof value === 'boolean' ? [] : [`${path}: boolean ではありません`];
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? [] : [`${path}: number ではありません`];
    case 'integer':
      return Number.isInteger(value) ? [] : [`${path}: integer ではありません`];
    case 'array':
      if (!Array.isArray(value)) return [`${path}: array ではありません`];
      return value.flatMap((item, i) => checkSchema(item, schema.items, `${path}[${i}]`));
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return [`${path}: object ではありません`];
      }
      const record = value as Record<string, unknown>;
      const errors: string[] = [];
      for (const key of Object.keys(record)) {
        if (!(key in schema.properties)) errors.push(`${path}.${key}: スキーマに無いキーです`);
      }
      for (const key of schema.required ?? []) {
        if (!(key in record)) errors.push(`${path}.${key}: 必須のキーがありません`);
      }
      for (const [key, sub] of Object.entries(schema.properties)) {
        if (key in record) errors.push(...checkSchema(record[key], sub, `${path}.${key}`));
      }
      return errors;
    }
  }
}

export interface RawOutputCheck {
  ok: boolean;
  errors: string[];
}

/** JSON として読めて、スキーマに適合するか。 */
export function checkRawOutput(text: string, schema: JsonSchema): RawOutputCheck {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, errors: ['JSON として読めません'] };
  }
  const errors = checkSchema(parsed, schema);
  return { ok: errors.length === 0, errors };
}
