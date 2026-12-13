import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { ConversationProvider, useConversation } from '@elevenlabs/react'
import { Eraser, Loader2, Mic, MicOff, PhoneOff, Send, Sparkles, X } from 'lucide-react'
import { useLocation } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { AssistantBubble } from './ChatAnswer'
import { useAssistantTools } from './useAssistantTools'
import { Button } from '@/components/ui/button'
import { NAV_ITEMS } from '@/config/navigation'
import { useMarket } from '@/context/MarketContext'
import { LANGUAGE_NATIVE_NAMES, SUPPORTED_LANGUAGES, isLanguage, type Language } from '@/i18n'
import { api, describeError } from '@/lib/api'
import { cn } from '@/lib/utils'
import type { ChatContext, ChatResponse, ChatTurn } from '@/types/market'

interface Line {
  id: number
  role: 'user' | 'agent' | 'note'
  text?: string
  resp?: ChatResponse
  error?: boolean
}

type MicState = 'unknown' | 'asking' | 'granted' | 'denied' | 'unsupported'

/** AgriSense Voice Assistant: a floating button on every page that opens the voice + text panel. */
const MIC_STORAGE_KEY = 'agri-intelligence.microphone'

export function VoiceAssistant() {
  return (
    <ConversationProvider>
      <VoicePanel />
    </ConversationProvider>
  )
}

function VoicePanel() {
  const { t, i18n } = useTranslation()
  const route = useLocation()
  const { location, cropName, crop: sharedCrop } = useMarket()
  const [open, setOpen] = useState(false)
  const [lang, setLang] = useState<Language>(isLanguage(i18n.language) ? i18n.language : 'en')
  const [lines, setLines] = useState<Line[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [starting, setStarting] = useState(false)
  const [mic, setMic] = useState<MicState>('unknown')
  const [problem, setProblem] = useState<string | null>(null)
  const [configured, setConfigured] = useState<boolean | null>(null)
  const [chatContext, setChatContext] = useState<ChatContext>({})
  const [mics, setMics] = useState<{ id: string; label: string }[]>([])
  const [micId, setMicId] = useState<string>(() => {
    try {
      return window.localStorage.getItem(MIC_STORAGE_KEY) ?? ''
    } catch {
      return ''
    }
  })
  const [level, setLevel] = useState(0)
  const [hearNothing, setHearNothing] = useState(false)
  const nextId = useRef(1)
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const launcherRef = useRef<HTMLButtonElement>(null)

  const add = useCallback((l: Omit<Line, 'id'>) => setLines((ls) => [...ls, { ...l, id: nextId.current++ }]), [])

  // The panel follows the site language until the farmer picks another one here.
  useEffect(() => {
    if (isLanguage(i18n.language)) setLang(i18n.language)
  }, [i18n.language])

  const tools = useAssistantTools(lang)
  const toolsRef = useRef(tools)
  useLayoutEffect(() => {
    toolsRef.current = tools
  }, [tools])

  const conversation = useConversation({
    onMessage: ({ message, role }) => {
      if (message?.trim()) add({ role: role === 'user' ? 'user' : 'agent', text: message })
    },
    onError: (message) => {
      // Never show internal details; the SDK message goes to the console for the administrator only.
      console.warn('Voice assistant error:', message)
      setProblem(t('voiceAssistant.errors.generic'))
    },
    onDisconnect: (details) => {
      if (details.reason === 'error') setProblem(t('voiceAssistant.errors.disconnected'))
    },
  })
  const { status, isSpeaking, isMuted, setMuted } = conversation
  const connected = status === 'connected'

  // The list of microphones (names are only available after permission was given).
  const loadMics = useCallback(async () => {
    try {
      const all = (await navigator.mediaDevices?.enumerateDevices?.()) ?? []
      setMics(all.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default').map((d, i) => ({ id: d.deviceId, label: d.label || `Microphone ${i + 1}` })))
    } catch {
      setMics([])
    }
  }, [])

  function chooseMic(id: string) {
    setMicId(id)
    setHearNothing(false)
    try {
      if (id) window.localStorage.setItem(MIC_STORAGE_KEY, id)
      else window.localStorage.removeItem(MIC_STORAGE_KEY)
    } catch {
      // not remembered if storage is unavailable
    }
    if (connected) void conversation.changeInputDevice?.({ inputDeviceId: id || undefined }).catch(() => setProblem(t('voiceAssistant.errors.generic')))
  }

  // Live microphone level while talking; warn when nothing reaches the voice service for a while.
  useEffect(() => {
    if (!connected || isMuted) return
    let silentFor = 0
    const timer = window.setInterval(() => {
      const v = conversation.getInputVolume?.() ?? 0
      setLevel(v)
      silentFor = v > 0.01 ? 0 : silentFor + 200
      if (silentFor >= 8000) setHearNothing(true)
      else if (silentFor === 0) setHearNothing(false)
    }, 200)
    return () => {
      window.clearInterval(timer)
      setLevel(0)
      setHearNothing(false)
    }
  }, [connected, isMuted, conversation])

  useEffect(() => {
    if (!open || configured !== null) return
    api
      .voiceConfig()
      .then((c) => setConfigured(c.voice_configured))
      .catch(() => setConfigured(false))
  }, [open, configured])

  useEffect(() => {
    listRef.current?.scrollTo?.({ top: listRef.current.scrollHeight, behavior: 'smooth' })
  }, [lines.length, busy, open])

  useEffect(() => {
    if (!open) return
    inputRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        launcherRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  // What the farmer is looking at, so the agent can say "on this page…" without asking.
  const pageKey = NAV_ITEMS.find((n) => n.path === route.pathname)?.key ?? 'other'
  const urlCrop = new URLSearchParams(route.search).get('crop') ?? sharedCrop
  const contextVars = useCallback(
    () => ({
      current_page: pageKey,
      crop: urlCrop ? cropName(urlCrop) : 'none',
      state: location.state_code ?? 'none',
      district: location.district ?? 'none',
      market: location.market_name ?? 'none',
      language: lang,
    }),
    [pageKey, urlCrop, cropName, location.state_code, location.district, location.market_name, lang],
  )

  // Keep a running conversation up to date when the page or area changes.
  const lastContext = useRef('')
  useEffect(() => {
    if (!connected) return
    const v = contextVars()
    const text = `Website context changed. Page: ${v.current_page}. Crop: ${v.crop}. State: ${v.state}. District: ${v.district}. Mandi: ${v.market}.`
    if (text !== lastContext.current) {
      lastContext.current = text
      conversation.sendContextualUpdate(text)
    }
  }, [connected, contextVars, conversation])

  async function start() {
    setProblem(null)
    if (!configured) {
      setProblem(t('voiceAssistant.notConfigured'))
      return
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setMic('unsupported')
      return
    }
    setStarting(true)
    try {
      // Ask for the microphone first, so the browser prompt appears right after the farmer pressed Start.
      setMic('asking')
      try {
        let stream: MediaStream
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: micId ? { deviceId: { exact: micId } } : true })
        } catch (err) {
          // The chosen microphone was unplugged: fall back to the default one.
          if (!micId || (err as DOMException)?.name === 'NotAllowedError') throw err
          chooseMic('')
          stream = await navigator.mediaDevices.getUserMedia({ audio: true })
        }
        stream.getTracks().forEach((tr) => tr.stop())
        setMic('granted')
        void loadMics()
      } catch {
        setMic('denied')
        return
      }
      let auth: { conversationToken: string; connectionType: 'webrtc' } | { agentId: string; connectionType: 'websocket' | 'webrtc' }
      try {
        const session = await api.voiceSession()
        // Public agent: WebSocket, where the browser streams the microphone itself. Some Windows PCs played the
        // agent's voice over WebRTC but sent ElevenLabs no microphone audio at all.
        auth =
          session.mode === 'public'
            ? { agentId: session.agent_id, connectionType: session.connection_type === 'webrtc' ? 'webrtc' : 'websocket' }
            : { conversationToken: session.conversation_token, connectionType: 'webrtc' }
      } catch (e) {
        const info = describeError(e)
        setProblem(info.serverMessage ?? t('voiceAssistant.errors.generic'))
        return
      }
      const clientTools = Object.fromEntries(
        Object.keys(toolsRef.current).map((name) => [name, (p: Record<string, unknown>) => toolsRef.current[name](p ?? {})]),
      )
      lastContext.current = ''
      conversation.startSession({
        ...auth,
        inputDeviceId: micId || undefined,
        clientTools,
        dynamicVariables: contextVars(),
        // Only the language is overridden: ElevenLabs refuses a first_message override for languages that
        // have a preset, and each preset already holds this website's translated greeting.
        overrides: { agent: { language: lang } },
      })
    } finally {
      setStarting(false)
    }
  }

  function end() {
    conversation.endSession()
    add({ role: 'note', text: t('voiceAssistant.status.ended') })
  }

  function changeLanguage(next: Language) {
    setLang(next)
    if (connected || status === 'connecting') {
      conversation.endSession()
      add({ role: 'note', text: t('voiceAssistant.restartForLanguage', { lang: LANGUAGE_NATIVE_NAMES[next] }) })
    }
  }

  async function send(e: FormEvent) {
    e.preventDefault()
    const message = input.trim().slice(0, 1000)
    if (!message || busy) return
    setInput('')
    add({ role: 'user', text: message })
    if (connected) {
      conversation.sendUserMessage(message)
      return
    }
    // Text fallback: the built-in assistant answers from the same stored records (no voice service needed).
    setBusy(true)
    const history: ChatTurn[] = lines
      .filter((l) => l.role !== 'note')
      .slice(-10)
      .map((l) => ({ role: l.role === 'user' ? 'user' : 'assistant', content: (l.text ?? l.resp?.text ?? l.resp?.kind ?? '').slice(0, 1000) }))
    try {
      const resp = await api.chat({
        message,
        language: lang,
        history,
        context: { ...chatContext, state_code: chatContext.state_code ?? location.state_code, district: chatContext.district ?? location.district },
      })
      setChatContext(resp.context)
      add({ role: 'agent', resp })
    } catch (err) {
      const info = describeError(err)
      add({ role: 'agent', error: true, text: info.code === 'rate_limited' ? t('errors.codes.rate_limited', { defaultValue: t('assistant.error') }) : t('assistant.error') })
    } finally {
      setBusy(false)
    }
  }

  function clear() {
    setLines([])
    setChatContext({})
    setProblem(null)
  }

  const statusKey =
    status === 'connecting' || starting
      ? 'connecting'
      : connected
        ? isMuted
          ? 'muted'
          : isSpeaking
            ? 'speaking'
            : 'listening'
        : 'idle'
  const micNote =
    mic === 'asking' ? t('voiceAssistant.mic.asking') : mic === 'denied' ? t('voiceAssistant.mic.denied') : mic === 'unsupported' ? t('voiceAssistant.mic.unsupported') : null

  return (
    <>
      {!open && (
        <button
          ref={launcherRef}
          type="button"
          onClick={() => setOpen(true)}
          aria-label={t('voiceAssistant.open')}
          className="animate-in fade-in zoom-in-75 fixed right-4 bottom-36 z-40 flex items-center gap-2 rounded-full bg-emerald-700 py-2.5 pr-5 pl-2.5 font-semibold text-white shadow-xl ring-4 ring-white/50 transition-transform hover:scale-105 hover:bg-emerald-800 focus-visible:ring-yellow-300 focus-visible:outline-none md:bottom-24 print:hidden"
        >
          <span className="relative flex size-10 items-center justify-center rounded-full bg-white text-emerald-700">
            <Mic className="size-5" aria-hidden />
            {connected && <span className="absolute inset-0 animate-ping rounded-full bg-emerald-300/60" aria-hidden />}
          </span>
          <span>{t('voiceAssistant.name')}</span>
        </button>
      )}
      {open && (
        <section
          role="dialog"
          aria-modal="false"
          aria-labelledby="voice-title"
          className="animate-in fade-in slide-in-from-bottom-6 fixed inset-x-2 bottom-2 z-50 flex max-h-[88svh] flex-col overflow-hidden rounded-3xl border border-white/40 bg-[oklch(0.98_0.01_120)] text-slate-900 shadow-2xl sm:inset-x-auto sm:right-4 sm:bottom-24 sm:max-h-[calc(100svh-8rem)] sm:w-[27rem] print:hidden"
        >
          <header className="flex items-center gap-3 bg-[linear-gradient(135deg,oklch(0.32_0.08_155),oklch(0.42_0.11_150))] px-4 py-3 text-white">
            <Avatar speaking={connected && isSpeaking} listening={connected && !isSpeaking && !isMuted} />
            <div className="min-w-0 flex-1">
              <h2 id="voice-title" className="font-bold">
                {t('voiceAssistant.title')}
              </h2>
              <p className="truncate text-xs text-white/85" role="status" aria-live="polite" data-testid="voice-status">
                {t(`voiceAssistant.status.${statusKey}`)}
              </p>
            </div>
            <button type="button" onClick={clear} className="rounded-full p-2 hover:bg-white/15" aria-label={t('voiceAssistant.clear')} title={t('voiceAssistant.clear')}>
              <Eraser className="size-4" aria-hidden />
            </button>
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                launcherRef.current?.focus()
              }}
              className="rounded-full p-2 hover:bg-white/15"
              aria-label={t('voiceAssistant.close')}
            >
              <X className="size-5" aria-hidden />
            </button>
          </header>

          <div className="flex flex-wrap items-center gap-3 border-b border-black/5 bg-white px-4 py-3">
            {connected ? (
              <>
                <button
                  type="button"
                  onClick={() => setMuted(!isMuted)}
                  aria-pressed={isMuted}
                  className={cn(
                    'flex size-16 items-center justify-center rounded-full text-white shadow-lg transition focus-visible:ring-4 focus-visible:ring-yellow-300 focus-visible:outline-none',
                    isMuted ? 'bg-slate-600' : 'bg-emerald-600',
                  )}
                  aria-label={isMuted ? t('voiceAssistant.unmute') : t('voiceAssistant.mute')}
                >
                  {isMuted ? <MicOff className="size-7" aria-hidden /> : <Mic className="size-7" aria-hidden />}
                </button>
                <Button type="button" variant="destructive" onClick={end} className="h-11 rounded-full px-4">
                  <PhoneOff aria-hidden /> {t('voiceAssistant.end')}
                </Button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => void start()}
                disabled={starting || status === 'connecting' || configured === null}
                className="flex h-16 flex-1 items-center justify-center gap-3 rounded-full bg-emerald-700 px-5 text-lg font-bold text-white shadow-lg transition hover:bg-emerald-800 focus-visible:ring-4 focus-visible:ring-yellow-300 focus-visible:outline-none disabled:opacity-60"
              >
                {starting || status === 'connecting' ? <Loader2 className="size-7 animate-spin" aria-hidden /> : <Mic className="size-7" aria-hidden />}
                {t('voiceAssistant.start')}
              </button>
            )}
            <label className="flex items-center gap-2 text-sm font-medium">
              <span className="sr-only sm:not-sr-only">{t('voiceAssistant.language')}</span>
              <select
                value={lang}
                onChange={(e) => changeLanguage(e.target.value as Language)}
                aria-label={t('voiceAssistant.language')}
                className="h-10 rounded-lg border border-slate-300 bg-white px-2 text-sm"
              >
                {SUPPORTED_LANGUAGES.map((l) => (
                  <option key={l} value={l}>
                    {LANGUAGE_NATIVE_NAMES[l]}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {(connected || mics.length > 1) && (
            <div className="flex flex-col gap-2 border-b border-black/5 bg-white px-4 py-2 text-sm">
              {mics.length > 1 && (
                <label className="flex items-center gap-2">
                  <span className="shrink-0 font-medium">{t('voiceAssistant.micChoose')}</span>
                  <select value={micId} onChange={(e) => chooseMic(e.target.value)} className="h-9 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2 text-sm">
                    <option value="">{t('voiceAssistant.micDefault')}</option>
                    {mics.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {connected && !isMuted && (
                <div className="flex items-center gap-2">
                  <span className="shrink-0 font-medium">{t('voiceAssistant.micLevel')}</span>
                  <span
                    className="h-2.5 flex-1 overflow-hidden rounded-full bg-slate-200"
                    role="meter"
                    aria-label={t('voiceAssistant.micLevel')}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(Math.min(1, level * 4) * 100)}
                  >
                    <span className="block h-full rounded-full bg-emerald-600 transition-[width] duration-150" style={{ width: `${Math.min(100, level * 400)}%` }} />
                  </span>
                </div>
              )}
            </div>
          )}

          {(problem || micNote || configured === false || hearNothing) && (
            <div className="flex flex-col gap-1 bg-amber-50 px-4 py-2 text-sm text-amber-950" role="alert">
              {micNote && <p>{micNote}</p>}
              {hearNothing && <p>{t('voiceAssistant.mic.silent')}</p>}
              {problem && <p>{problem}</p>}
              {configured === false && !problem && <p>{t('voiceAssistant.notConfigured')}</p>}
            </div>
          )}

          <div ref={listRef} className="min-h-40 flex-1 overflow-y-auto px-3 py-3" aria-live="polite" aria-label={t('voiceAssistant.transcript')}>
            {lines.length === 0 && (
              <div className="rounded-2xl bg-white p-3 text-sm shadow-sm">
                <p>{t('voiceAssistant.greeting', { lng: lang })}</p>
                <p className="mt-2 text-xs text-slate-700">{t('voiceAssistant.privacy')}</p>
              </div>
            )}
            <div className="flex flex-col gap-3">
              {lines.map((l) =>
                l.role === 'note' ? (
                  <p key={l.id} className="self-center text-xs text-slate-700">
                    {l.text}
                  </p>
                ) : l.role === 'user' ? (
                  <div key={l.id} className="self-end rounded-2xl rounded-br-md bg-emerald-700 px-3 py-2 text-sm text-white">
                    <span className="sr-only">{t('voiceAssistant.you')}: </span>
                    {l.text}
                  </div>
                ) : (
                  <div key={l.id} className="max-w-[95%] self-start rounded-2xl rounded-bl-md bg-white px-3 py-2 text-sm shadow-sm">
                    <span className="sr-only">{t('voiceAssistant.name')}: </span>
                    {l.resp ? <AssistantBubble r={l.resp} /> : <p className={cn('whitespace-pre-line', l.error && 'text-red-800')}>{l.text}</p>}
                  </div>
                ),
              )}
              {busy && (
                <div className="flex items-center gap-1 self-start rounded-2xl bg-white px-3 py-3 shadow-sm" role="status" aria-label={t('assistant.typing')}>
                  {[0, 150, 300].map((d) => (
                    <span key={d} className="size-2 animate-bounce rounded-full bg-emerald-600" style={{ animationDelay: `${d}ms` }} />
                  ))}
                </div>
              )}
            </div>
          </div>

          <form onSubmit={send} className="flex items-center gap-2 border-t border-black/5 bg-white px-3 py-3">
            <label htmlFor="voice-input" className="sr-only">
              {t('voiceAssistant.inputLabel')}
            </label>
            <input
              id="voice-input"
              ref={inputRef}
              value={input}
              maxLength={1000}
              onChange={(e) => setInput(e.target.value)}
              placeholder={connected ? t('voiceAssistant.placeholderVoice') : t('voiceAssistant.placeholder')}
              className="h-11 flex-1 rounded-full border border-slate-300 bg-white px-4 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-emerald-500/40"
            />
            <Button type="submit" size="icon" className="size-11 rounded-full" disabled={busy || !input.trim()} aria-label={t('voiceAssistant.send')}>
              <Send />
            </Button>
          </form>
        </section>
      )}
    </>
  )
}

function Avatar({ speaking, listening }: { speaking: boolean; listening: boolean }) {
  return (
    <span className="relative flex size-11 shrink-0 items-center justify-center rounded-full bg-white/15 ring-2 ring-white/40" aria-hidden>
      <Sparkles className="size-5 text-yellow-200" />
      {speaking && <span className="absolute inset-0 animate-ping rounded-full bg-yellow-200/40" />}
      {listening && <span className="absolute -right-0.5 -bottom-0.5 size-3.5 animate-pulse rounded-full bg-emerald-300 ring-2 ring-emerald-900" />}
    </span>
  )
}
