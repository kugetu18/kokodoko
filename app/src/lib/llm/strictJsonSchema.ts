/**
 * JsonSchema → strict な JSON Schema（OpenAI の `text.format.schema`、Anthropic の `output_config.format.schema`）。
 *
 * SDK を import しない純関数。変換の規則:
 * - 全 object に `additionalProperties: false` を付ける。
 * - `required` は必須で、`properties` のキーの集合と一致しなければ throw する（strict は全キー必須）。
 * - ルートは object でなければ throw する。
 * - キーの順序は固定（type → items / properties → required → additionalProperties）。
 *   同じ入力は常に同じ JSON 文字列になる（プロンプトキャッシュの一致のため）。
 */
import type { JsonSchema } from './types';

export function toStrictJsonSchema(schema: JsonSchema): Record<string, unknown> {
  if (schema.type !== 'object') {
    throw new Error(
      `strict スキーマのルートは object である必要があります（type: "${schema.type}"）`,
    );
  }
  return convert(schema, '$');
}

function convert(schema: JsonSchema, path: string): Record<string, unknown> {
  switch (schema.type) {
    case 'string':
    case 'boolean':
    case 'number':
    case 'integer':
      return { type: schema.type };
    case 'array':
      return { type: 'array', items: convert(schema.items, `${path}[]`) };
    case 'object': {
      const keys = Object.keys(schema.properties);
      const required = schema.required;
      if (!required) {
        throw new Error(`strict スキーマの ${path} に required がありません（全キーの指定が必要です）`);
      }
      const requiredSet = new Set(required);
      const matches =
        requiredSet.size === required.length &&
        requiredSet.size === keys.length &&
        keys.every((key) => requiredSet.has(key));
      if (!matches) {
        throw new Error(
          `strict スキーマの ${path} の required が properties のキーと一致しません` +
            `（properties: [${keys.join(', ')}]、required: [${required.join(', ')}]）`,
        );
      }
      const properties: Record<string, unknown> = {};
      for (const key of keys) {
        properties[key] = convert(schema.properties[key], `${path}.${key}`);
      }
      return {
        type: 'object',
        properties,
        required: [...required],
        additionalProperties: false,
      };
    }
  }
}
