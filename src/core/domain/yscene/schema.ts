import { z } from 'zod'
import { YSCENE_MANIFEST_TYPE, YSCENE_SCHEMA_VERSION } from './types'

/**
 * YScene 清单的结构层校验：只负责 JSON 反序列化后的字段、类型、枚举与格式。
 * 跨对象规则（引用是否存在、ID 是否重复、路径是否越界）在 scene.semantic-validator.ts。
 *
 * 所有对象都是 strict：Agent 把 `position` 写成 `positions` 时必须立刻报错，而不是静默忽略。
 */

const idSchema = z
  .string()
  .min(1)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/, 'id must use letters, digits, dot, dash, colon or underscore so it stays DOM/CSS safe')

const finiteNumber = z.number().finite()

const pointSchema = z
  .object({
    x: finiteNumber,
    y: finiteNumber,
  })
  .strict()

const sizeSchema = z
  .object({
    width: finiteNumber.positive(),
    height: finiteNumber.positive(),
  })
  .strict()

const viewBoxSchema = z
  .string()
  .trim()
  .regex(/^-?\d*\.?\d+(?:[\s,]+-?\d*\.?\d+){3}$/, 'viewBox must be four numbers "min-x min-y width height" separated by spaces or commas')

const sideSchema = z.enum(['left', 'right', 'top', 'bottom'])

const moduleTypeSchema = z.enum(['svg', 'text', 'mermaid'])

const portSchema = pointSchema.extend({ side: sideSchema.optional() }).strict()

const moduleSchema = z
  .object({
    id: idSchema,
    src: z.string().min(1),
    /** 缺省按 `src` 后缀推断（见 `inferSceneModuleType`），显式写法优先。 */
    type: moduleTypeSchema.optional(),
    viewBox: viewBoxSchema.optional(),
    ports: z.record(idSchema, portSchema).optional(),
    title: z.string().min(1).optional(),
  })
  .strict()

const instanceSchema = z
  .object({
    id: idSchema,
    module: idSchema,
    position: pointSchema,
    /** 缺省时按模块 viewBox 的原始尺寸铺开（viewBox 也未声明则由 SVG 根节点决定）。 */
    size: sizeSchema.optional(),
    z: finiteNumber.int().optional(),
  })
  .strict()

const groupSchema = z
  .object({
    id: idSchema,
    title: z.string().min(1).optional(),
    /** 成员实例 id；组框按成员包围盒自动算，作者不写坐标。 */
    instances: z.array(idSchema).min(1),
  })
  .strict()

/** 端点两种写法：本场景端口（`instance` + `port`），或指向另一个 `.yscene` 的出口桩（`scene`）。 */
const edgeEndpointSchema = z
  .object({
    instance: idSchema.optional(),
    port: idSchema.optional(),
    scene: z.string().min(1).optional(),
    /** 出口桩的显示名；缺省用目标文件名。 */
    title: z.string().min(1).optional(),
  })
  .strict()
  .refine((endpoint) => (endpoint.scene ? !endpoint.instance && !endpoint.port : Boolean(endpoint.instance && endpoint.port)), {
    message: 'edge endpoint needs either `instance` + `port`, or `scene` for a cross-scene stub',
  })
  .refine((endpoint) => (endpoint.title ? Boolean(endpoint.scene) : true), { message: 'edge endpoint `title` is only valid together with `scene`' })

const edgeSchema = z
  .object({
    id: idSchema,
    from: edgeEndpointSchema,
    to: edgeEndpointSchema,
    label: z.string().min(1).optional(),
    routing: z.enum(['straight', 'orthogonal']).optional(),
  })
  .strict()

const interactionTargetSchema = z
  .object({
    instance: idSchema,
    element: idSchema.optional(),
  })
  .strict()

const tooltipPayload = z.object({ text: z.string().min(1) }).strict()
const inspectorPayload = z
  .object({
    document: z.string().min(1).optional(),
    text: z.string().min(1).optional(),
    title: z.string().min(1).optional(),
  })
  .strict()
  .refine((value) => Boolean(value.document || value.text), { message: 'open-inspector needs `document` or `text`' })
const navigatePayload = z
  .object({
    scene: z.string().min(1),
    title: z.string().min(1).optional(),
  })
  .strict()
const openFilePayload = z.object({ file: z.string().min(1) }).strict()

const eventSchema = z.enum(['hover', 'click', 'dblclick', 'contextmenu', 'focus'])
const navEventSchema = z.enum(['click', 'dblclick', 'contextmenu'])

/** action 与 payload 形状绑死，避免 `navigate-to` 少写 `scene` 也能过校验。 */
const interactionSchema = z.discriminatedUnion('action', [
  z
    .object({
      target: interactionTargetSchema,
      event: eventSchema,
      action: z.literal('show-tooltip'),
      payload: tooltipPayload,
    })
    .strict(),
  z
    .object({
      target: interactionTargetSchema,
      event: eventSchema,
      action: z.literal('open-inspector'),
      payload: inspectorPayload,
    })
    .strict(),
  z
    .object({
      target: interactionTargetSchema,
      event: navEventSchema,
      action: z.literal('navigate-to'),
      payload: navigatePayload,
    })
    .strict(),
  z
    .object({
      target: interactionTargetSchema,
      event: eventSchema,
      action: z.literal('highlight-related'),
      payload: z.object({}).strict(),
    })
    .strict(),
  z
    .object({
      target: interactionTargetSchema,
      event: navEventSchema,
      action: z.literal('open-file'),
      payload: openFilePayload,
    })
    .strict(),
])

export const sceneManifestSchema = z
  .object({
    type: z.literal(YSCENE_MANIFEST_TYPE),
    schemaVersion: z.literal(YSCENE_SCHEMA_VERSION),
    scene: z
      .object({
        id: idSchema,
        title: z.string().min(1).optional(),
        layout: z
          .object({
            mode: z.enum(['manual', 'auto']),
            /** 仅 `auto` 生效：主排列方向，缺省从左到右。 */
            direction: z.enum(['right', 'down']).optional(),
            /** 仅 `auto` 生效：相邻节点净间距，缺省 120。 */
            nodeNodeSpacing: finiteNumber.positive().max(600).optional(),
          })
          .strict(),
      })
      .strict(),
    modules: z.array(moduleSchema).min(1),
    instances: z.array(instanceSchema).min(1),
    groups: z.array(groupSchema).optional(),
    edges: z.array(edgeSchema).optional(),
    interactions: z.array(interactionSchema).optional(),
  })
  .strict()

export type YSceneManifest = z.infer<typeof sceneManifestSchema>
export type YSceneManifestModule = YSceneManifest['modules'][number]
export type YSceneManifestInstance = YSceneManifest['instances'][number]
/** `edges` 是可选集合，没法按 [number] 取元素，端点类型单独推断给 Parser 用。 */
export type YSceneManifestEdgeEndpoint = z.infer<typeof edgeEndpointSchema>

export const SUPPORTED_SCHEMA_VERSIONS: readonly number[] = [YSCENE_SCHEMA_VERSION]
