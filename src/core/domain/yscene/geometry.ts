import type { YSceneEdgeRouting, YSceneInstance, YSceneModule, YScenePoint, YScenePortSide, YSceneSize, YSceneViewBox } from './types'

/** 根 SVG viewBox 相对内容包围盒的外扩比例，保证边线标签和端口桩不被裁掉。 */
export const SCENE_BOUNDS_PADDING_RATIO = 0.06

/** 正交折线离开端口时的直线段长度（SVG 局部坐标换算后按场景坐标计算）。 */
export const EDGE_STUB_LENGTH = 24

/** 折线拐角的圆角半径（Scene 坐标），会被相邻段长度夹住。 */
export const EDGE_CORNER_RADIUS = 10

/** 线端从端口向内收口的距离：箭头停在端口锚点外沿，既不压模块边框也不盖住圆点。 */
export const EDGE_END_GAP = 6

/** 连线标签胶囊高度（Scene 坐标），绘制层与堆叠间距都认这一个数。 */
export const EDGE_LABEL_HEIGHT = 20

/** 同段标签堆叠时在胶囊之间留的缝隙，两枚时线正好从缝里露出来。 */
export const EDGE_LABEL_STACK_GAP = 6

/** 沿轴间距小于这个值的同段标签算同一簇，需要错开。 */
export const EDGE_LABEL_CLUSTER_SPAN = 120

/** 标签锚点：最长段中点 + 该段的正交基（axis 已归一化朝向，normal 就是堆叠方向）。 */
export type EdgeLabelAnchor = { point: YScenePoint; axis: YScenePoint; normal: YScenePoint }

const NUMBER_TOKEN_PATTERN = /-?\d*\.?\d+(?:e[-+]?\d+)?/gi

/**
 * 解析 `min-x min-y width height`：空格/逗号分隔，负号也可兼作分隔符（`0-0-480-260`）。
 * 宽高非正视为无效，交由调用方报错。
 */
export function parseViewBox(value: string | undefined | null): YSceneViewBox | null {
  if (!value) return null
  const tokens = value.match(NUMBER_TOKEN_PATTERN)
  if (!tokens || tokens.length !== 4) return null
  const [minX, minY, width, height] = tokens.map(Number)
  if (![minX, minY, width, height].every((entry) => Number.isFinite(entry))) return null
  if (width <= 0 || height <= 0) return null
  return { minX, minY, width, height }
}

/** 端口未声明朝向时，按端口在 viewBox 中的位置推断离开模块的方向。 */
export function inferPortSide(viewBox: YSceneViewBox, point: YScenePoint): YScenePortSide {
  const centerX = viewBox.minX + viewBox.width / 2
  const centerY = viewBox.minY + viewBox.height / 2
  const deltaX = point.x - centerX
  const deltaY = point.y - centerY
  if (Math.abs(deltaX) >= Math.abs(deltaY)) return deltaX >= 0 ? 'right' : 'left'
  return deltaY >= 0 ? 'bottom' : 'top'
}

export function resolveModuleViewBox(module: YSceneModule, svgViewBox: string | null, svgSize: YSceneSize | null): YSceneViewBox | null {
  if (module.declaredViewBox) return module.declaredViewBox
  return resolveActualViewBox(svgViewBox, svgSize)
}

/** 模块实际产出内容的坐标基准；机器生成的 Mermaid 尺寸不能由清单里的声明值覆盖。 */
export function resolveActualViewBox(svgViewBox: string | null, svgSize: YSceneSize | null): YSceneViewBox | null {
  const parsed = parseViewBox(svgViewBox)
  if (parsed) return parsed
  if (svgSize && svgSize.width > 0 && svgSize.height > 0) return { minX: 0, minY: 0, width: svgSize.width, height: svgSize.height }
  return null
}

/** 把作者写在声明 viewBox 里的端口坐标映射到实际内容 viewBox。 */
export function mapPointBetweenViewBoxes(from: YSceneViewBox, to: YSceneViewBox, point: YScenePoint): YScenePoint {
  if (from.width <= 0 || from.height <= 0) return { x: point.x, y: point.y }
  return {
    x: to.minX + ((point.x - from.minX) / from.width) * to.width,
    y: to.minY + ((point.y - from.minY) / from.height) * to.height,
  }
}

/**
 * SVG 局部坐标 → Scene 坐标：先减掉 viewBox 原点，再按实例的显示尺寸缩放，最后平移到实例位置。
 * 三套坐标（SVG 局部 / Scene / Viewport）只在 Viewport 由 ZoomPanViewport 处理，这里不掺和。
 */
export function localToScenePoint(viewBox: YSceneViewBox, instance: YSceneInstance, point: YScenePoint): YScenePoint {
  const scaleX = instance.size.width / viewBox.width
  const scaleY = instance.size.height / viewBox.height
  return {
    x: instance.position.x + (point.x - viewBox.minX) * scaleX,
    y: instance.position.y + (point.y - viewBox.minY) * scaleY,
  }
}

function stubVector(side: YScenePortSide): YScenePoint {
  if (side === 'left') return { x: -1, y: 0 }
  if (side === 'right') return { x: 1, y: 0 }
  if (side === 'top') return { x: 0, y: -1 }
  return { x: 0, y: 1 }
}

function isHorizontal(side: YScenePortSide): boolean {
  return side === 'left' || side === 'right'
}

/** 去掉重合点与共线中间点，避免渲染出零长度段和冗余拐点。 */
export function simplifyPoints(points: YScenePoint[]): YScenePoint[] {
  const deduped: YScenePoint[] = []
  for (const point of points) {
    const last = deduped[deduped.length - 1]
    if (last && Math.abs(last.x - point.x) < 0.01 && Math.abs(last.y - point.y) < 0.01) continue
    deduped.push(point)
  }
  const result: YScenePoint[] = []
  for (const point of deduped) {
    result.push(point)
    if (result.length < 3) continue
    const [a, b, c] = result.slice(-3)
    const collinear = (Math.abs(a.x - b.x) < 0.01 && Math.abs(b.x - c.x) < 0.01) || (Math.abs(a.y - b.y) < 0.01 && Math.abs(b.y - c.y) < 0.01)
    if (collinear) result.splice(result.length - 2, 1)
  }
  return result
}

/**
 * 端口外伸桩长度：对端在端口朝向的外侧时先直直地伸出来再拐，
 * 对端在背后（或正对面贴得很近）时不伸桩，避免折线穿回模块自己。
 */
function resolveStubLength(from: YScenePoint, peer: YScenePoint, side: YScenePortSide): number {
  const delta = isHorizontal(side) ? (side === 'right' ? peer.x - from.x : from.x - peer.x) : side === 'bottom' ? peer.y - from.y : from.y - peer.y
  if (delta <= 0) return 0
  return Math.min(EDGE_STUB_LENGTH, delta / 2)
}

export function buildEdgePoints(from: YScenePoint, fromSide: YScenePortSide, to: YScenePoint, toSide: YScenePortSide, routing: YSceneEdgeRouting): YScenePoint[] {
  if (routing === 'straight') return simplifyPoints([from, to])
  const fromVector = stubVector(fromSide)
  const toVector = stubVector(toSide)
  const fromStub = resolveStubLength(from, to, fromSide)
  const toStub = resolveStubLength(to, from, toSide)
  const anchorFrom = { x: from.x + fromVector.x * fromStub, y: from.y + fromVector.y * fromStub }
  const anchorTo = { x: to.x + toVector.x * toStub, y: to.y + toVector.y * toStub }
  const midpoints: YScenePoint[] = []
  if (isHorizontal(fromSide) && isHorizontal(toSide)) {
    const midX = (anchorFrom.x + anchorTo.x) / 2
    midpoints.push({ x: midX, y: anchorFrom.y }, { x: midX, y: anchorTo.y })
  } else if (!isHorizontal(fromSide) && !isHorizontal(toSide)) {
    const midY = (anchorFrom.y + anchorTo.y) / 2
    midpoints.push({ x: anchorFrom.x, y: midY }, { x: anchorTo.x, y: midY })
  } else if (isHorizontal(fromSide)) {
    midpoints.push({ x: anchorTo.x, y: anchorFrom.y })
  } else {
    midpoints.push({ x: anchorFrom.x, y: anchorTo.y })
  }
  return simplifyPoints([from, anchorFrom, ...midpoints, anchorTo, to])
}

function distance(from: YScenePoint, to: YScenePoint): number {
  return Math.hypot(to.x - from.x, to.y - from.y)
}

/** -0 与 0 等价，但会渗进 path 序列化和断言里；单位向量出图前统一折成 0。 */
function dropNegativeZero(vector: YScenePoint): YScenePoint {
  return { x: vector.x === 0 ? 0 : vector.x, y: vector.y === 0 ? 0 : vector.y }
}

/** 沿 point → towards 方向把 point 推进 maxDistance，最多推进半段，避免越过相邻拐点。 */
function pullTowards(point: YScenePoint, towards: YScenePoint, maxDistance: number): YScenePoint {
  const length = distance(point, towards)
  if (length === 0) return { x: point.x, y: point.y }
  const ratio = Math.min(maxDistance, length / 2) / length
  return { x: point.x + (towards.x - point.x) * ratio, y: point.y + (towards.y - point.y) * ratio }
}

/**
 * 两端各向内收一段，让箭头停在端口锚点外沿。
 * 收口只作用于绘制用的点集，端口圆点与标签仍按原始端口坐标计算。
 */
export function trimEdgeEnds(points: YScenePoint[], gap: number): YScenePoint[] {
  if (points.length < 2) return points.map((point) => ({ x: point.x, y: point.y }))
  const result = points.map((point) => ({ x: point.x, y: point.y }))
  const last = result.length - 1
  // 两端都按原始相邻点计算：先改头再算尾会让尾端朝已被挪动的头端收口。
  result[0] = pullTowards(points[0], points[1], gap)
  result[last] = pullTowards(points[last], points[last - 1], gap)
  return result
}

/**
 * 连线标签锚在最长直线段的中点，并带上该段的正交基：
 * 总长中点常落在拐点或短桩上会压住折角，基向量则给同段多标签错开用。
 * 段长并列时取靠前的那段，保证同输入同输出。
 */
export function edgeLabelAnchor(points: YScenePoint[]): EdgeLabelAnchor | null {
  if (points.length < 2) return null
  let best: [YScenePoint, YScenePoint] | null = null
  let bestLength = 0
  for (let index = 0; index < points.length - 1; index += 1) {
    const length = distance(points[index], points[index + 1])
    if (length <= bestLength) continue
    best = [points[index], points[index + 1]]
    bestLength = length
  }
  if (!best) return { point: { x: points[0].x, y: points[0].y }, axis: { x: 1, y: 0 }, normal: { x: 0, y: 1 } }
  const [from, to] = best
  const length = distance(from, to)
  const raw = { x: (to.x - from.x) / length, y: (to.y - from.y) / length }
  // 朝向归一化：同一条线上的标签不管线往哪边走，堆叠顺序都一致。
  const flipped = raw.x < 0 || (raw.x === 0 && raw.y < 0) ? { x: -raw.x, y: -raw.y } : raw
  const axis = dropNegativeZero(flipped)
  return {
    point: { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 },
    axis,
    normal: dropNegativeZero({ x: -axis.y, y: axis.x }),
  }
}

/**
 * 同一条线段上的多个标签沿法线对称堆开：平行连线（同一对端口之间的多条线）
 * 的锚点会完全重合，胶囊叠在一起就糊成一团字。
 * 输入输出等长且按序对应，null（无标签）原样透传。
 */
export function spreadEdgeLabels(anchors: Array<EdgeLabelAnchor | null>): Array<YScenePoint | null> {
  const result: Array<YScenePoint | null> = anchors.map((anchor) => (anchor ? { x: anchor.point.x, y: anchor.point.y } : null))
  const rows = new Map<string, Array<{ index: number; along: number; cross: number }>>()
  anchors.forEach((anchor, index) => {
    if (!anchor) return
    const along = anchor.point.x * anchor.axis.x + anchor.point.y * anchor.axis.y
    const cross = anchor.point.x * anchor.normal.x + anchor.point.y * anchor.normal.y
    const key = `${Math.round(anchor.axis.x * 1000)}:${Math.round(anchor.axis.y * 1000)}:${Math.round(cross)}`
    const row = rows.get(key)
    if (row) row.push({ index, along, cross })
    else rows.set(key, [{ index, along, cross }])
  })

  for (const row of rows.values()) {
    row.sort((left, right) => left.along - right.along)
    let cluster: typeof row = []
    const flush = () => {
      // 簇内以线为对称轴上下（左右）错开，两枚时中间仍留出一条缝让线露出来。
      cluster.forEach((entry, position) => {
        const anchor = anchors[entry.index]
        if (!anchor) return
        const offset = (position - (cluster.length - 1) / 2) * (EDGE_LABEL_HEIGHT + EDGE_LABEL_STACK_GAP)
        result[entry.index] = { x: anchor.point.x + anchor.normal.x * offset, y: anchor.point.y + anchor.normal.y * offset }
      })
      cluster = []
    }
    for (const entry of row) {
      if (cluster.length > 0 && entry.along - cluster[cluster.length - 1].along > EDGE_LABEL_CLUSTER_SPAN) flush()
      cluster.push(entry)
    }
    if (cluster.length > 0) flush()
  }
  return result
}

/** 跨场景出口桩伸出端口外的长度（Scene 坐标）：只表意「这条线通向别的场景」，不去接对方的坐标。 */
export const SCENE_CROSS_STUB_LENGTH = 72

/** 出口桩末端留给目标场景名胶囊的空间：线提前停住，箭头才不会被文字压住。 */
export const SCENE_CROSS_CHIP_INSET = 32

/**
 * 出口桩折点与名字胶囊中心：从端口沿朝向直直伸出去。
 * 桩只有一段直线，不做圆角，也不与对端算中线——另一端根本不在本场景里。
 */
export function crossSceneStub(from: YScenePoint, side: YScenePortSide, length = SCENE_CROSS_STUB_LENGTH): { points: YScenePoint[]; labelPoint: YScenePoint } {
  const vector = stubVector(side)
  return {
    points: [
      { x: from.x, y: from.y },
      { x: from.x + vector.x * (length - SCENE_CROSS_CHIP_INSET), y: from.y + vector.y * (length - SCENE_CROSS_CHIP_INSET) },
    ],
    labelPoint: { x: from.x + vector.x * length, y: from.y + vector.y * length },
  }
}

/**
 * 折线 → path 数据。`cornerRadius` 大于 0 时在每个拐点做圆角：先走到入角点，
 * 再以拐点为控制点做二次曲线出角；半径被相邻两段各夹到一半，短段不会溢出。
 */
export function pointsToPath(points: YScenePoint[], cornerRadius = 0): string {
  if (points.length === 0) return ''
  const move = (point: YScenePoint, command: 'M' | 'L') => `${command}${round(point.x)} ${round(point.y)}`
  if (points.length < 3 || cornerRadius <= 0) return points.map((point, index) => move(point, index === 0 ? 'M' : 'L')).join(' ')

  const segments: string[] = [move(points[0], 'M')]
  for (let index = 1; index < points.length - 1; index += 1) {
    const previous = points[index - 1]
    const corner = points[index]
    const next = points[index + 1]
    const radius = Math.min(cornerRadius, distance(previous, corner) / 2, distance(corner, next) / 2)
    if (radius <= 0.01) {
      segments.push(move(corner, 'L'))
      continue
    }
    const entry = pullTowards(corner, previous, radius)
    const exit = pullTowards(corner, next, radius)
    segments.push(move(entry, 'L'), `Q${round(corner.x)} ${round(corner.y)} ${round(exit.x)} ${round(exit.y)}`)
  }
  segments.push(move(points[points.length - 1], 'L'))
  return segments.join(' ')
}

function round(value: number): number {
  return Math.round(value * 100) / 100
}

/** 场景包围盒：实例（或分组框）的并集再加一圈留白。 */
export function computeSceneBounds(instances: Array<Pick<YSceneInstance, 'position' | 'size'>>): { x: number; y: number; width: number; height: number } {
  if (instances.length === 0) return { x: 0, y: 0, width: 1, height: 1 }
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const instance of instances) {
    minX = Math.min(minX, instance.position.x)
    minY = Math.min(minY, instance.position.y)
    maxX = Math.max(maxX, instance.position.x + instance.size.width)
    maxY = Math.max(maxY, instance.position.y + instance.size.height)
  }
  const width = Math.max(1, maxX - minX)
  const height = Math.max(1, maxY - minY)
  const padding = Math.max(32, Math.round(Math.max(width, height) * SCENE_BOUNDS_PADDING_RATIO))
  return { x: minX - padding, y: minY - padding, width: width + padding * 2, height: height + padding * 2 }
}

/** 分组框在成员并集外再留的余量（Scene 坐标），标题文字就落在上边留白里。 */
export const SCENE_GROUP_PADDING = 24

/** 分组框 = 成员实例的并集外扩一圈；作者不写坐标，框完全由成员算出。 */
export function computeGroupBox(members: Array<Pick<YSceneInstance, 'position' | 'size'>>): { x: number; y: number; width: number; height: number } | null {
  if (members.length === 0) return null
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const member of members) {
    minX = Math.min(minX, member.position.x)
    minY = Math.min(minY, member.position.y)
    maxX = Math.max(maxX, member.position.x + member.size.width)
    maxY = Math.max(maxY, member.position.y + member.size.height)
  }
  return { x: minX - SCENE_GROUP_PADDING, y: minY - SCENE_GROUP_PADDING, width: maxX - minX + SCENE_GROUP_PADDING * 2, height: maxY - minY + SCENE_GROUP_PADDING * 2 }
}
