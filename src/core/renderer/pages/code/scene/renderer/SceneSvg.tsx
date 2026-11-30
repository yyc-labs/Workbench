import { useLayoutEffect, useRef, useState } from 'react'
import { useI18n } from '../../../../i18n'
import { EDGE_LABEL_HEIGHT, SCENE_GROUP_PADDING } from '../../../../../domain/yscene/geometry'
import type { ComposedInstance, ComposedScene } from '../../../../../domain/yscene/compose'
import type { YScenePoint } from '../../../../../domain/yscene/types'
import { SCENE_EDGE_ATTRIBUTE } from '../scene.interaction'

/**
 * 场景绘制层：根 SVG 的 viewBox 由实例与分组框包围盒推出，层序自下而上是「分组带 → 连线 → 模块 → 端口锚点 → 标签」，
 * 标签压在一切之上，保证胶囊文字不被连线、模块边框或端口圆点遮挡。
 *
 * 模块内容用嵌套 `<svg viewBox width height>` 摆放，SVG 规范自己完成「局部坐标 → 场景坐标」的
 * 缩放平移，因此模块内部的 `<defs>`、渐变、嵌套分组都不需要重写坐标；ID 冲突已在命名空间层解决。
 * 连线由本层统一绘制（compose 已把折点算成圆角 path、标签锚点算好错开），标签、箭头与端口圆点都跟着场景坐标缩放。
 */

const SVG_MODULE_MAX_PLACEHOLDER_FONT = 18
const SVG_MODULE_MIN_PLACEHOLDER_FONT = 12
/** 端口圆点半径与连线标签胶囊字号/内边距：都是 Scene 坐标，随场景一起缩放。 */
const SCENE_PORT_DOT_RADIUS = 3.5
const EDGE_LABEL_FONT_SIZE = 12
const EDGE_LABEL_PAD_X = 8
/** 分组带的圆角与标题落位：都落在几何层算好的那圈留白里，随场景一起缩放。 */
const SCENE_GROUP_RADIUS = 16
const SCENE_GROUP_TITLE_INSET = SCENE_GROUP_PADDING - 8
const SCENE_GROUP_TITLE_BASELINE = SCENE_GROUP_PADDING - 6
const SCENE_GROUP_TITLE_FONT = 13

function placeholderFontSize(instance: ComposedInstance): number {
  const basis = Math.min(instance.size.width / 12, instance.size.height / 6)
  return Math.max(SVG_MODULE_MIN_PLACEHOLDER_FONT, Math.min(SVG_MODULE_MAX_PLACEHOLDER_FONT, basis))
}

function ModulePlaceholder({ instance }: { instance: ComposedInstance }) {
  const { t } = useI18n()
  const fontSize = placeholderFontSize(instance)
  const label = instance.title || instance.instanceId
  const reasonText =
    instance.status === 'loading'
      ? t('codeWorkspace.scene.moduleLoading')
      : instance.failureReason === 'unsupported-type'
        ? t('codeWorkspace.scene.moduleUnsupportedType', { src: instance.src })
        : instance.failureReason === 'oversized'
          ? t('codeWorkspace.scene.moduleOversized')
          : instance.failureReason === 'too-complex'
            ? t('codeWorkspace.scene.moduleTooComplex')
            : instance.failureReason === 'render-failed'
              ? t('codeWorkspace.scene.moduleRenderFailed')
              : t('codeWorkspace.scene.moduleBroken', { src: instance.src })
  return (
    <g className={`scene-module-placeholder ${instance.status === 'error' ? 'is-error' : ''}`}>
      <rect x={0} y={0} width={instance.size.width} height={instance.size.height} rx={fontSize} />
      <text x={fontSize} y={instance.size.height / 2 - fontSize * 0.35} style={{ fontSize }}>
        {label}
      </text>
      <text x={fontSize} y={instance.size.height / 2 + fontSize * 1.1} className="scene-module-placeholder-detail" style={{ fontSize: fontSize * 0.78 }}>
        {reasonText}
      </text>
    </g>
  )
}

/**
 * 首帧按「中日韩整宽、其余半宽」估算胶囊宽度，挂载后用实测字宽修正一次。
 * 直接留 0 宽会让标签先裸压在线段上，再突然长出底衬。
 */
function estimateLabelWidth(text: string): number {
  let units = 0
  for (const char of text) units += /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(char) ? 1 : 0.56
  return units * EDGE_LABEL_FONT_SIZE
}

function EdgeLabel({ point, text, dimmed, edgeId }: { point: YScenePoint; text: string; dimmed: boolean; edgeId: string | null }) {
  const textRef = useRef<SVGTextElement | null>(null)
  const [width, setWidth] = useState(() => estimateLabelWidth(text))
  useLayoutEffect(() => {
    const node = textRef.current
    const measured = typeof node?.getComputedTextLength === 'function' ? node.getComputedTextLength() : 0
    if (measured > 0) setWidth(measured)
  }, [text])
  const boxWidth = width + EDGE_LABEL_PAD_X * 2
  return (
    <g className={`scene-edge-label ${dimmed ? 'is-dimmed' : ''} ${edgeId ? 'is-actionable' : ''}`} transform={`translate(${point.x} ${point.y})`} pointerEvents={edgeId ? 'auto' : 'none'} {...(edgeId ? { [SCENE_EDGE_ATTRIBUTE]: edgeId } : {})}>
      <rect className="scene-edge-label-bg" x={-boxWidth / 2} y={-EDGE_LABEL_HEIGHT / 2} width={boxWidth} height={EDGE_LABEL_HEIGHT} rx={EDGE_LABEL_HEIGHT / 2} />
      <text ref={textRef} className="scene-edge-label-text" fontSize={EDGE_LABEL_FONT_SIZE} textAnchor="middle" dominantBaseline="middle">
        {text}
      </text>
    </g>
  )
}

type SceneSvgProps = {
  scene: ComposedScene
  /** marker id 带场景名，避免同文档内多个场景互相借用箭头定义。 */
  markerId: string
  /** highlight-related 的目标实例；null 表示不高亮。 */
  highlightInstanceIds: Set<string> | null
  highlightedEdgeIds: Set<string> | null
}

export function SceneSvg({ scene, markerId, highlightInstanceIds, highlightedEdgeIds }: SceneSvgProps) {
  const activeMarkerId = `${markerId}-active`
  return (
    <svg className="scene-svg" xmlns="http://www.w3.org/2000/svg" viewBox={scene.viewBox} width={scene.bounds.width} height={scene.bounds.height} style={{ width: scene.bounds.width, height: scene.bounds.height }}>
      <defs>
        <marker id={markerId} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
          <path d="M0 0 L10 5 L0 10 z" className="scene-edge-arrow" />
        </marker>
        {/* marker 内容不在连线的子树里，:hover/.is-active 选不到它，只能按状态各给一枚。 */}
        <marker id={activeMarkerId} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
          <path d="M0 0 L10 5 L0 10 z" className="scene-edge-arrow is-active" />
        </marker>
      </defs>
      <g className="scene-group-layer" pointerEvents="none">
        {scene.groups.map((group) => {
          const dimmed = highlightInstanceIds !== null && !group.instanceIds.some((instanceId) => highlightInstanceIds.has(instanceId))
          return (
            <g key={group.id} className={`scene-group ${dimmed ? 'is-dimmed' : ''}`}>
              <rect className="scene-group-band" x={group.box.x} y={group.box.y} width={group.box.width} height={group.box.height} rx={SCENE_GROUP_RADIUS} />
              {group.title ? (
                <text className="scene-group-title" x={group.box.x + SCENE_GROUP_TITLE_INSET} y={group.box.y + SCENE_GROUP_TITLE_BASELINE} style={{ fontSize: SCENE_GROUP_TITLE_FONT }}>
                  {group.title}
                </text>
              ) : null}
            </g>
          )
        })}
      </g>
      <g className="scene-edge-layer">
        {scene.edges.map((edge) => {
          const active = highlightedEdgeIds?.has(edge.id) === true
          const dimmed = highlightInstanceIds !== null && !active
          return (
            <g key={edge.id} className={`scene-edge ${edge.crossScene ? 'is-cross' : ''} ${dimmed ? 'is-dimmed' : ''} ${active ? 'is-active' : ''}`}>
              <path className="scene-edge-halo" d={edge.d} pointerEvents="none" />
              <path className="scene-edge-path" d={edge.d} markerEnd={`url(#${active ? activeMarkerId : markerId})`} pointerEvents="none" />
              {/* 只有这条透明粗线接受指针：命中仍走场景的事件委托，模块的悬停与点击照旧。 */}
              <path className="scene-edge-hit" d={edge.d} fill="none" pointerEvents="stroke" data-scene-edge={edge.id} />
            </g>
          )
        })}
      </g>
      <g className="scene-module-layer">
        {scene.instances.map((instance) => {
          const dimmed = highlightInstanceIds !== null && !highlightInstanceIds.has(instance.instanceId)
          return (
            <g key={instance.instanceId} data-scene-instance={instance.instanceId} className={`scene-module ${dimmed ? 'is-dimmed' : ''}`} transform={`translate(${instance.position.x} ${instance.position.y})`}>
              {instance.status === 'ready' && instance.innerMarkup ? (
                // styleScopeId：mermaid 的样式全写在 `#根id .xxx` 里，而内层标记不含原根节点，
                // 所以把这枚 id 挂到承载它的嵌套 `<svg>` 上，那些规则才选得到东西。
                <svg id={instance.styleScopeId ?? undefined} className="scene-module-svg" x={0} y={0} width={instance.size.width} height={instance.size.height} viewBox={instance.viewBox ?? undefined} dangerouslySetInnerHTML={{ __html: instance.innerMarkup }} />
              ) : (
                <ModulePlaceholder instance={instance} />
              )}
            </g>
          )
        })}
      </g>
      {/* 端口圆点压在模块之上：它标的正是连线落在模块边框上的锚点，被模块底色盖住就失去意义。 */}
      <g className="scene-port-layer" pointerEvents="none">
        {scene.ports.map((port) => {
          const dimmed = highlightInstanceIds !== null && !port.edgeIds.some((edgeId) => highlightedEdgeIds?.has(edgeId) === true)
          return <circle key={port.key} className={`scene-port-dot ${dimmed ? 'is-dimmed' : ''}`} cx={port.point.x} cy={port.point.y} r={SCENE_PORT_DOT_RADIUS} />
        })}
      </g>
      {/* 标签永远画在最顶层：连线短、胶囊长时，端口圆点与模块边框都不许再从文字上穿过。 */}
      <g className="scene-edge-label-layer" pointerEvents="none">
        {scene.edges.map((edge) => {
          if (!edge.label || !edge.labelPoint) return null
          return (
            <EdgeLabel
              key={edge.id}
              point={edge.labelPoint}
              text={edge.label}
              dimmed={highlightInstanceIds !== null && !highlightedEdgeIds?.has(edge.id)}
              // 出口桩的胶囊就是跳转按钮，其余标签仍只做展示，不吃指针。
              edgeId={edge.crossScene ? edge.id : null}
            />
          )
        })}
      </g>
    </svg>
  )
}
