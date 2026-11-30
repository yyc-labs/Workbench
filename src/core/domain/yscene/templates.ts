/** scene init 模板与 references 同源（docs/todo/22 §7.3）：最小合法 manifest，测试钉住同步。 */
export const YSCENE_MINIMAL_TEMPLATE = `{
  "type": "workbench-yscene",
  "schemaVersion": 1,
  "scene": { "id": "example-scene", "title": "示例场景", "layout": { "mode": "manual" } },
  "modules": [
    { "id": "box-a", "src": "assets/box-a.svg" },
    { "id": "box-b", "src": "assets/box-b.svg" }
  ],
  "instances": [
    { "id": "a", "module": "box-a", "position": { "x": 0, "y": 0 }, "size": { "width": 120, "height": 80 } },
    { "id": "b", "module": "box-b", "position": { "x": 260, "y": 0 }, "size": { "width": 120, "height": 80 } }
  ],
  "edges": []
}
`

export const SCENE_DOC_TOPICS = ['protocol', 'manifest-schema', 'diagnostic-codes', 'examples'] as const
export type SceneDocTopic = (typeof SCENE_DOC_TOPICS)[number]
