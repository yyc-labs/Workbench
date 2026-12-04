import { Loader2, Pause, Play, Volume2, VolumeX } from 'lucide-react'
import { type CSSProperties, type RefObject, useEffect, useRef, useState } from 'react'
import { useI18n } from '../../../i18n'
import { FileViewerOpenButton, FileViewerShell } from './fileViewerShared'

type FileMediaViewerProps = {
  /** `yyc-file://` 流式地址：直接给 <video>/<audio>，不再解码 data URL。 */
  src: string
  kind: 'video' | 'audio'
  projectPath: string
  relativePath: string
}

function formatMediaTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  const total = Math.floor(seconds)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  }
  return `${minutes}:${String(secs).padStart(2, '0')}`
}

function MediaControls({ mediaRef }: { mediaRef: RefObject<HTMLMediaElement | null> }) {
  const { t } = useI18n()
  const [playing, setPlaying] = useState(false)
  const [muted, setMuted] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)

  useEffect(() => {
    const media = mediaRef.current
    if (!media) return
    const sync = () => {
      setPlaying(!media.paused && !media.ended)
      setMuted(media.muted)
      setCurrentTime(media.currentTime)
      setDuration(Number.isFinite(media.duration) ? media.duration : 0)
    }
    sync()
    const events = ['play', 'pause', 'ended', 'timeupdate', 'durationchange', 'volumechange'] as const
    for (const event of events) media.addEventListener(event, sync)
    return () => {
      for (const event of events) media.removeEventListener(event, sync)
    }
  }, [mediaRef])

  const togglePlay = () => {
    const media = mediaRef.current
    if (!media) return
    if (media.paused) void media.play()
    else media.pause()
  }

  const toggleMute = () => {
    const media = mediaRef.current
    if (!media) return
    media.muted = !media.muted
  }

  const seek = (value: number) => {
    const media = mediaRef.current
    if (!media || !Number.isFinite(value)) return
    media.currentTime = value
    setCurrentTime(value)
  }

  const progress = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0

  const seekInput = (
    <input
      type="range"
      className="code-media-seek"
      min={0}
      max={duration > 0 ? duration : 1}
      step={0.1}
      value={Math.min(currentTime, duration > 0 ? duration : 0)}
      disabled={duration <= 0}
      onChange={(event) => seek(Number(event.target.value))}
      style={{ '--media-progress': `${progress}%` } as CSSProperties}
      aria-label={t('codeWorkspace.mediaSeek')}
    />
  )

  return (
    <div className={`code-media-controls${playing ? '' : ' is-paused'}`}>
      <button type="button" className="code-media-btn" onClick={togglePlay} title={t(playing ? 'codeWorkspace.mediaPause' : 'codeWorkspace.mediaPlay')} aria-label={t(playing ? 'codeWorkspace.mediaPause' : 'codeWorkspace.mediaPlay')}>
        {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
      </button>
      <span className="code-media-time">{formatMediaTime(currentTime)}</span>
      {seekInput}
      <span className="code-media-time">{formatMediaTime(duration)}</span>
      <button type="button" className="code-media-btn" onClick={toggleMute} title={t(muted ? 'codeWorkspace.mediaUnmute' : 'codeWorkspace.mediaMute')} aria-label={t(muted ? 'codeWorkspace.mediaUnmute' : 'codeWorkspace.mediaMute')}>
        {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
      </button>
    </div>
  )
}

export function FileMediaViewer({ src, kind, projectPath, relativePath }: FileMediaViewerProps) {
  const { t } = useI18n()
  const mediaRef = useRef<HTMLMediaElement | null>(null)
  const [ready, setReady] = useState(false)

  // 直接用流式地址：video 拖动进度依赖 Range，主进程按区间读取，不再整份进内存。
  useEffect(() => {
    if (kind !== 'video') {
      setReady(true)
      return
    }
    let active = true
    const probe = document.createElement('video')
    probe.preload = 'metadata'
    probe.muted = true
    const handleProbeReady = () => {
      if (active) setReady(true)
    }
    setReady(false)
    probe.addEventListener('loadeddata', handleProbeReady)
    probe.src = src
    return () => {
      active = false
      probe.removeEventListener('loadeddata', handleProbeReady)
      probe.removeAttribute('src')
      probe.load()
    }
  }, [src, kind])
  const [error, setError] = useState<string | null>(null)

  // 切换文件 / 刷新时清掉上一份的错误态（新地址可能就是好的）。
  useEffect(() => {
    setError(null)
  }, [src])

  const playErrorMessage = t(kind === 'video' ? 'codeWorkspace.videoNotPlayable' : 'codeWorkspace.audioNotPlayable')

  const toggleVideoPlay = () => {
    const media = mediaRef.current
    if (!media) return
    if (media.paused) void media.play()
    else media.pause()
  }

  return (
    <FileViewerShell title={relativePath} actions={<FileViewerOpenButton projectPath={projectPath} relativePath={relativePath} />}>
      {error ? <div className="code-file-viewer-error">{error}</div> : null}
      {!error && kind === 'video' && !ready ? (
        <div className="code-media-loading">
          <Loader2 className="h-4 w-4 animate-spin" />
        </div>
      ) : null}
      {!error && ready ? (
        <div className={`code-file-viewer-media-shell${kind === 'audio' ? ' is-audio' : ''}`}>
          {kind === 'video' ? (
            <video
              ref={(el) => {
                mediaRef.current = el
              }}
              src={src}
              className="code-file-viewer-media"
              playsInline
              onClick={toggleVideoPlay}
              onError={() => setError(playErrorMessage)}
            />
          ) : (
            <audio
              ref={(el) => {
                mediaRef.current = el
              }}
              src={src}
              className="code-file-viewer-audio"
              onError={() => setError(playErrorMessage)}
            />
          )}
          <MediaControls mediaRef={mediaRef} />
        </div>
      ) : null}
    </FileViewerShell>
  )
}
