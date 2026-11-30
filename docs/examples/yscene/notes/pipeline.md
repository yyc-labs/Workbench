派发链路的三条硬约束：

- worktree 含 junction 时，删除前必须先断开，否则 rimraf 会跟进真实的 node_modules。
- 会话关联靠 prompt 行首的 `[#记录id]` 锚点按需匹配，不落盘。
- 自动布局只推节点位置，连线仍由场景自己画，position 不能省。
