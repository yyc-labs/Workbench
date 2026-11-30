import { ipcMain } from 'electron'
import type { SceneValidateFileRequest } from '../../../shared/sceneValidation/types'
import { IPC } from '../ipc'
import { sceneValidationService } from '../scene/sceneValidationService'
import type { RegisterIpcHandlersDependencies } from './registerIpcHandlers.shared'

/** scene（docs/todo/22 §3）：GUI 完整校验经 application 用例，与 CLI 同一实现；WSL distro 取应用探测到的 capability。 */
export function registerSceneIpcHandlers(deps: Pick<RegisterIpcHandlersDependencies, 'getCapability'>): void {
  ipcMain.handle(IPC.SCENE_VALIDATE_FILE, (_event, request: SceneValidateFileRequest) => sceneValidationService.validateFile(request, deps.getCapability))
}
