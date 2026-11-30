import { ipcRenderer } from 'electron'
import type { SceneValidateFileRequest, SceneValidateFileResult } from '../../shared/sceneValidation/types'
import { IPC } from '../main/ipc'

export function createSceneInvokeApi() {
  return {
    validateSceneFile: (request: SceneValidateFileRequest) => ipcRenderer.invoke(IPC.SCENE_VALIDATE_FILE, request) as Promise<SceneValidateFileResult>,
  }
}
