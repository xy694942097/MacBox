import type { CSSProperties, JSX } from 'react'
import {
  DANMAKU_DISPLAY_AREAS,
  DANMAKU_MODES,
  DANMAKU_POSITIONS,
  type DanmakuMode,
  type DanmakuPosition
} from '../../../core/danmaku'
import {
  defaultPlaybackPreferences,
  type PlaybackPreferences,
  type PlaybackPreferencesPatch
} from '../../../core/playbackHistory'

const AREA_LABELS: Record<(typeof DANMAKU_DISPLAY_AREAS)[number], string> = {
  0.1: '10%',
  0.2: '20%',
  0.5: '50%'
}

const POSITION_LABELS: Record<DanmakuPosition, string> = {
  top: '上半屏',
  bottom: '下半屏'
}

const MODE_LABELS: Record<DanmakuMode, string> = {
  scroll: '滚动',
  top: '顶部',
  bottom: '底部'
}

const SPEED_MIN = 0.5
const SPEED_MAX = 2

function percent(ratio: number): string {
  return `${Math.round(ratio * 100)}%`
}

/** Slider fill from the left edge, as a share of the track. */
function fillStyle(min: number, max: number, value: number): CSSProperties {
  const share = Math.min(1, Math.max(0, (value - min) / (max - min)))
  return { '--value': `${percent(share)}` } as CSSProperties
}

interface DanmakuSettingsPanelProps {
  preferences: PlaybackPreferences
  onUpdate: (patch: PlaybackPreferencesPatch) => void
  /** Where the comments come from and how to match another title. */
  matchSection?: JSX.Element
}

/**
 * Danmaku display settings, opened from the player control bar the way
 * Bilibili keeps them next to its danmaku switch.
 */
export function DanmakuSettingsPanel({
  preferences,
  onUpdate,
  matchSection
}: DanmakuSettingsPanelProps): JSX.Element {
  const enabled = preferences.danmakuEnabled
  const defaults = defaultPlaybackPreferences()

  return (
    <div className="player-popover danmaku-panel" role="dialog" aria-label="弹幕设置" data-testid="danmaku-settings-panel">
      <div className="danmaku-panel-head">
        <span className="danmaku-panel-title">弹幕</span>
        <button
          type="button"
          role="switch"
          className={`danmaku-switch${enabled ? ' on' : ''}`}
          aria-checked={enabled}
          aria-label="弹幕开关"
          onClick={() => onUpdate({ danmakuEnabled: !enabled })}
          data-testid="danmaku-settings-enabled"
        >
          <span className="danmaku-switch-knob" />
        </button>
      </div>

      {matchSection && (
        <>
          {matchSection}
          <div className="danmaku-panel-divider" />
        </>
      )}

      <div className="danmaku-panel-row">
        <span className="danmaku-panel-label">显示区域</span>
        <div className="danmaku-segment" role="group" aria-label="弹幕显示区域">
          {DANMAKU_DISPLAY_AREAS.map((area) => (
            <button
              key={area}
              type="button"
              className={area === preferences.danmakuDisplayArea ? 'active' : ''}
              aria-pressed={area === preferences.danmakuDisplayArea}
              onClick={() => onUpdate({ danmakuDisplayArea: area })}
              data-testid="danmaku-settings-area"
              data-value={area}
            >
              {AREA_LABELS[area]}
            </button>
          ))}
        </div>
      </div>

      <div className="danmaku-panel-row">
        <span className="danmaku-panel-label">显示位置</span>
        <div className="danmaku-segment" role="group" aria-label="弹幕显示位置">
          {DANMAKU_POSITIONS.map((position) => (
            <button
              key={position}
              type="button"
              className={position === preferences.danmakuPosition ? 'active' : ''}
              aria-pressed={position === preferences.danmakuPosition}
              onClick={() => onUpdate({ danmakuPosition: position })}
              data-testid="danmaku-settings-position"
              data-value={position}
            >
              {POSITION_LABELS[position]}
            </button>
          ))}
        </div>
      </div>

      <div className="danmaku-panel-row">
        <span className="danmaku-panel-label">弹幕类型</span>
        <div className="danmaku-segment" role="group" aria-label="显示的弹幕类型">
          {DANMAKU_MODES.map((mode) => {
            // As on Bilibili, a lit button is a type that is shown.
            const shown = !preferences.danmakuBlockedModes.includes(mode)
            const blockedModes = shown
              ? [...preferences.danmakuBlockedModes, mode]
              : preferences.danmakuBlockedModes.filter((item) => item !== mode)
            return (
              <button
                key={mode}
                type="button"
                className={shown ? 'active' : ''}
                aria-pressed={shown}
                title={shown ? '点击隐藏这类弹幕' : '点击显示这类弹幕'}
                onClick={() => onUpdate({ danmakuBlockedModes: blockedModes })}
                data-testid="danmaku-settings-mode"
                data-value={mode}
              >
                {MODE_LABELS[mode]}
              </button>
            )
          })}
        </div>
      </div>

      <label className="danmaku-panel-row">
        <span className="danmaku-panel-label">速度</span>
        <input
          className="danmaku-panel-slider"
          style={fillStyle(SPEED_MIN, SPEED_MAX, preferences.danmakuSpeed)}
          type="range"
          min={SPEED_MIN}
          max={SPEED_MAX}
          step={0.25}
          value={preferences.danmakuSpeed}
          onChange={(event) => onUpdate({ danmakuSpeed: Number(event.target.value) })}
          aria-label="弹幕速度"
          data-testid="danmaku-settings-speed"
        />
        <span className="danmaku-panel-value">{preferences.danmakuSpeed}x</span>
      </label>

      <label className="danmaku-panel-row">
        <span className="danmaku-panel-label">不透明度</span>
        <input
          className="danmaku-panel-slider"
          style={fillStyle(10, 100, Math.round(preferences.danmakuOpacity * 100))}
          type="range"
          min={10}
          max={100}
          step={5}
          value={Math.round(preferences.danmakuOpacity * 100)}
          onChange={(event) => onUpdate({ danmakuOpacity: Number(event.target.value) / 100 })}
          aria-label="弹幕不透明度"
          data-testid="danmaku-settings-opacity"
        />
        <span className="danmaku-panel-value">{percent(preferences.danmakuOpacity)}</span>
      </label>

      <label className="danmaku-panel-row">
        <span className="danmaku-panel-label">字号</span>
        <input
          className="danmaku-panel-slider"
          style={fillStyle(70, 160, Math.round(preferences.danmakuFontScale * 100))}
          type="range"
          min={70}
          max={160}
          step={10}
          value={Math.round(preferences.danmakuFontScale * 100)}
          onChange={(event) => onUpdate({ danmakuFontScale: Number(event.target.value) / 100 })}
          aria-label="弹幕字号"
          data-testid="danmaku-settings-font-scale"
        />
        <span className="danmaku-panel-value">{percent(preferences.danmakuFontScale)}</span>
      </label>

      <button
        type="button"
        className="danmaku-panel-reset"
        onClick={() =>
          onUpdate({
            danmakuEnabled: defaults.danmakuEnabled,
            danmakuOpacity: defaults.danmakuOpacity,
            danmakuFontScale: defaults.danmakuFontScale,
            danmakuSpeed: defaults.danmakuSpeed,
            danmakuDisplayArea: defaults.danmakuDisplayArea,
            danmakuPosition: defaults.danmakuPosition,
            danmakuBlockedModes: defaults.danmakuBlockedModes
          })
        }
        data-testid="danmaku-settings-reset"
      >
        恢复默认
      </button>
    </div>
  )
}
