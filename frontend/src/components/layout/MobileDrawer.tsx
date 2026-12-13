import { Menu } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { BrandMark } from './BrandMark'
import { useSidebar } from './SidebarContext'
import { SidebarNav } from './SidebarNav'

/** Phones: a menu button that slides in the full menu; choosing a page closes it. */
export function MobileMenuButton() {
  const { t } = useTranslation()
  const { drawerOpen, setDrawerOpen } = useSidebar()
  return (
    <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
      <SheetTrigger asChild>
        <button
          type="button"
          aria-label={t('nav.openMenu')}
          className="flex size-10 items-center justify-center rounded-lg text-slate-900 outline-none hover:bg-emerald-600/10 focus-visible:ring-[3px] focus-visible:ring-emerald-600/50 md:hidden"
        >
          <Menu className="size-6" aria-hidden />
        </button>
      </SheetTrigger>
      <SheetContent side="left" className="w-76 max-w-[85vw] border-r bg-white p-0 text-slate-900">
        <SheetTitle className="sr-only">{t('nav.menuTitle')}</SheetTitle>
        <SheetDescription className="sr-only">Agri Intelligence</SheetDescription>
        <div className="flex h-18 items-center px-5">
          <BrandMark />
        </div>
        <div className="flex-1 overflow-y-auto px-3 pb-6">
          <SidebarNav onNavigate={() => setDrawerOpen(false)} />
        </div>
      </SheetContent>
    </Sheet>
  )
}
