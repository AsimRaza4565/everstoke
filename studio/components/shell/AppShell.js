'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useTheme } from 'next-themes';
import {
  Menu,
  X,
  Sun,
  Moon,
  ChevronsLeft,
  ChevronsRight,
  Pickaxe,
  LogOut,
} from 'lucide-react';
import { NAV } from './nav';
import { cn } from '@/lib/utils';
import { Button } from '@/components/untitledui/base/buttons/button';
import { ButtonUtility } from '@/components/untitledui/base/buttons/button-utility';

function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const dark = !mounted || theme !== 'light';
  return (
    <ButtonUtility
      size="sm"
      color="tertiary"
      tooltip={dark ? 'Light theme' : 'Dark theme'}
      icon={mounted && !dark ? Sun : Moon}
      onClick={() => setTheme(dark ? 'light' : 'dark')}
      aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
    />
  );
}

function NavGroups({ collapsed, onNavigate }) {
  const pathname = usePathname();
  return (
    <nav className="flex-1 overflow-y-auto py-3 px-3">
      <div className={cn('space-y-1', collapsed && 'qs-rail')}>
        {NAV.map((i) => {
          const active = pathname === i.href;
          const Icon = i.icon;
          return (
            <Link
              key={i.href}
              href={i.href}
              onClick={onNavigate}
              title={collapsed ? i.label : undefined}
              className={cn('qs-side-link', active && 'active')}
            >
              <Icon />
              <span className="truncate">{i.label}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

function Brand({ collapsed }) {
  return (
    <Link href="/" className="flex items-center gap-3 px-5 h-[58px] shrink-0 border-b border-white/10 active:scale-[0.98] transition-transform duration-100 ease-out">
      <span
        className="flex items-center justify-center w-8 h-8 rounded-lg shrink-0"
        style={{ background: 'var(--accent)' }}
      >
        <Pickaxe size={16} color="#0a0a0a" strokeWidth={2.4} />
      </span>
      {!collapsed ? (
        <span className="min-w-0">
          <span className="block font-display font-bold text-[15px] tracking-tight text-white leading-none">Everstoke Studio</span>
        </span>
      ) : null}
    </Link>
  );
}

export default function AppShell({ children }) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem('qs-sidebar') === '1');
    } catch {}
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem('qs-sidebar', collapsed ? '1' : '0');
    } catch {}
  }, [collapsed]);
  useEffect(() => setMobileOpen(false), [pathname]);

  // Bare pages — no sidebar, no topbar: login only.
  if (pathname === '/login') return <>{children}</>;

  const logout = async () => {
    setLoggingOut(true);
    try {
      await fetch('/api/logout', { method: 'POST' });
    } catch {}
    router.replace('/login');
  };

  const sidebarInner = (collapsedState, isMobile = false) => (
    <>
      <Brand collapsed={collapsedState && !isMobile} />
      <NavGroups collapsed={collapsedState && !isMobile} onNavigate={() => setMobileOpen(false)} />
      {!isMobile ? (
        <div className={cn('qs-side-foot p-3 shrink-0 flex items-center', collapsedState ? 'justify-center' : 'justify-end')}>
          <button
            className="qs-side-collapse"
            onClick={() => setCollapsed((c) => !c)}
            aria-label={collapsedState ? 'Expand sidebar' : 'Collapse sidebar'}
            title={collapsedState ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsedState ? <ChevronsRight size={14} /> : <ChevronsLeft size={14} />}
          </button>
        </div>
      ) : null}
    </>
  );

  return (
    <div className="min-h-screen flex bg-bg-primary overflow-x-clip">
      {/* desktop sidebar */}
      <aside
        className="hidden lg:flex flex-col sticky top-0 h-screen shrink-0 z-30 qs-side transition-[width] duration-200 ease-out"
        style={{ width: collapsed ? 64 : 246 }}
      >
        {sidebarInner(collapsed)}
      </aside>

      {/* mobile drawer */}
      {mobileOpen ? (
        <div className="lg:hidden fixed inset-0 z-50">
          <div className="absolute inset-0 bg-black/55 backdrop-blur-[2px]" onClick={() => setMobileOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-[250px] qs-side flex flex-col pop-in">
            <button className="absolute top-2 right-2 z-10 w-11 h-11 flex items-center justify-center rounded-lg text-[#98a2a7] hover:text-white transition-colors" onClick={() => setMobileOpen(false)} aria-label="Close menu">
              <X size={16} />
            </button>
            {sidebarInner(false, true)}
          </aside>
        </div>
      ) : null}

      {/* main column */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-40 h-[58px] border-b border-border-secondary backdrop-blur-xl bg-bg-primary/85">
          <div className="h-full px-4 md:px-6 flex items-center gap-3">
            <button className="lg:hidden icon-btn" onClick={() => setMobileOpen(true)} aria-label="Open menu">
              <Menu size={16} />
            </button>

            <div className="flex-1" />

            <ThemeToggle />

            <Button
              size="sm"
              color="secondary"
              onClick={logout}
              isDisabled={loggingOut}
              iconLeading={<LogOut size={14} />}
            >
              {loggingOut ? 'Signing out…' : 'Log out'}
            </Button>
          </div>
        </header>

        <main className="relative w-full min-w-0 px-4 md:px-6 py-5 md:py-7 max-w-[1240px] mx-auto">
          <div key={pathname} className="fade-up">
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
