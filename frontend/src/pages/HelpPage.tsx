import { useEffect } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ArrowRight, BookOpen, Compass, Mic, Sprout } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { PageHeader } from '@/components/common/PageHeader'
import { Section } from '@/components/common/Section'
import { Button } from '@/components/ui/button'
import { HELP_TOPICS } from '@/config/help'
import { NAV_ITEMS } from '@/config/navigation'

const TERMS = ['modal', 'minmax', 'median', 'arrivals', 'supplyDemand', 'excess', 'shortage', 'forecast', 'volatility', 'netRevenue'] as const

/** Help & Learn: how to use each page, plain-language meanings of market words, and the voice assistant. */
export function HelpPage() {
  const { t } = useTranslation()
  const [params] = useSearchParams()
  const topic = params.get('topic')

  useEffect(() => {
    if (topic && (HELP_TOPICS as readonly string[]).includes(topic)) {
      document.getElementById(`help-${topic}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }, [topic])

  return (
    <div className="flex flex-col gap-6">
      <PageHeader navKey="help" />

      <section id="help-start" className="scroll-mt-24">
        <Section icon={<Sprout className="size-5" />} title={t('help.start.title')} subtitle={t('help.start.subtitle')}>
          <ol className="grid gap-3 sm:grid-cols-2">
            {(['1', '2', '3', '4'] as const).map((n) => (
              <li key={n} className="flex gap-3 rounded-xl bg-white p-3">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-emerald-700 text-sm font-bold text-white">{n}</span>
                <span className="text-slate-900">{t(`help.start.steps.${n}`)}</span>
              </li>
            ))}
          </ol>
        </Section>
      </section>

      <section id="help-pages" className="scroll-mt-24">
        <Section icon={<Compass className="size-5" />} title={t('help.pages.title')} subtitle={t('help.pages.subtitle')}>
          <ul className="grid gap-3 md:grid-cols-2">
            {NAV_ITEMS.filter((i) => i.key !== 'help').map((item) => (
              <li key={item.key} className="flex flex-col gap-2 rounded-xl bg-white p-4">
                <div className="flex items-center gap-2 font-semibold text-slate-900">
                  <item.icon className="size-5 text-emerald-700" aria-hidden />
                  {t(`nav.items.${item.key}.label`)}
                </div>
                <p className="text-sm text-slate-800">{t(`nav.items.${item.key}.description`)}</p>
                <Button asChild variant="outline" size="sm" className="self-start">
                  <Link to={item.path}>
                    {t('help.pages.open')} <ArrowRight aria-hidden />
                  </Link>
                </Button>
              </li>
            ))}
          </ul>
        </Section>
      </section>

      <section id="help-terms" className="scroll-mt-24">
        <Section icon={<BookOpen className="size-5" />} title={t('help.terms.title')} subtitle={t('help.terms.subtitle')}>
          <dl className="grid gap-3 md:grid-cols-2">
            {TERMS.map((k) => (
              <div key={k} className="rounded-xl bg-white p-4">
                <dt className="font-semibold text-slate-900">{t(`help.terms.items.${k}.term`)}</dt>
                <dd className="mt-1 text-sm text-slate-800">{t(`help.terms.items.${k}.meaning`)}</dd>
              </div>
            ))}
          </dl>
          <p className="text-muted-foreground mt-3 text-xs">{t('help.terms.note')}</p>
        </Section>
      </section>

      <section id="help-voice" className="scroll-mt-24">
        <Section icon={<Mic className="size-5" />} title={t('help.voice.title')} subtitle={t('help.voice.subtitle')}>
          <ol className="flex list-decimal flex-col gap-2 pl-5 text-slate-900">
            {(['1', '2', '3', '4', '5'] as const).map((n) => (
              <li key={n}>{t(`help.voice.steps.${n}`)}</li>
            ))}
          </ol>
          <p className="text-muted-foreground mt-3 text-sm">{t('help.voice.privacy')}</p>
        </Section>
      </section>
    </div>
  )
}
