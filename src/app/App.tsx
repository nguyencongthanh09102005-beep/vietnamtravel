import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Bookmark, LoaderCircle, Search, Share2, WandSparkles } from 'lucide-react';
import { AuthScreen } from './components/AuthScreen';
import { ProvinceDetails } from './components/ProvinceDetails';
import { TravelAiAssistant } from './components/TravelAiAssistant';
import { TravelCollections } from './components/TravelCollections';
import { AiItineraryPlanner } from './components/AiItineraryPlanner';
import { UserMenu } from './components/UserMenu';
import { VietnamMap } from './components/VietnamMap';
import { AdminDashboard } from './components/AdminDashboard';
import { provincesData, type ProvinceId } from '../data/provincesData';
import { resolveHistoricalProvince } from '../data/historicalProvinceAliases';
import type { AuthStateResponse, AuthUser } from '../types/auth';
import { rank, readSelection, type Hit, type Section } from '../utils/discovery';
import type { SavedItinerary } from '../utils/itinerary';

function hasPasswordRecoveryLink(): boolean {
  if (typeof window === 'undefined') return false;
  const query = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  return query.get('type') === 'recovery' && Boolean(query.get('access_token'));
}

function getProvinceFromUrl(): string {
  if (typeof window === 'undefined') return '';
  const id = new URLSearchParams(window.location.search).get('province') ?? '';
  return resolveHistoricalProvince(id) ?? '';
}

export default function App() {
  const [selectedProvince, setSelectedProvince] = useState(getProvinceFromUrl);
  const [keyword, setKeyword] = useState('');
  const [extraAliases, setExtraAliases] = useState<Array<{ alias: string; provinceId: ProvinceId }>>([]);
  const [activeSearchIndex, setActiveSearchIndex] = useState(-1);
  const [started, setStarted] = useState(() => Boolean(getProvinceFromUrl()) || hasPasswordRecoveryLink());
  const [forceRecovery, setForceRecovery] = useState(hasPasswordRecoveryLink);
  const [shareMessage, setShareMessage] = useState('');
  const [aiOpen, setAiOpen] = useState(false);
  const [authLoading, setAuthLoading] = useState(true);
  const [authConfigured, setAuthConfigured] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [guestMode, setGuestMode] = useState(true);
  const owner = user ? 'user:' + user.id : 'guest';
  const [selection, setSelection] = useState(() => readSelection(location.search));
  const [items, setItems] = useState<Hit[]>([]);
  const [indexState, setIndexState] = useState<'idle'|'loading'|'ready'|'error'>('idle');
  const [addition, setAddition] = useState<string | null>(null);
  const [tripContext, setTripContext] = useState('');
  const searching = Boolean(keyword.trim());
  useEffect(() => {
    if (!searching) return;
    const controller = new AbortController();
    setIndexState('loading');
    const timer = setTimeout(async () => {
      try {
        const response = await fetch('/api/content?view=index', {signal: AbortSignal.any([controller.signal,AbortSignal.timeout(10000)]),cache:'no-store'});
        const data = await response.json();
        if (!response.ok || !Array.isArray(data.items)) throw Error();
        if (!controller.signal.aborted) { setItems(data.items); setIndexState('ready'); setActiveSearchIndex(-1); }
      } catch {
        if (!controller.signal.aborted) setIndexState('error');
      }
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); setItems([]); };
  }, [searching]);
  useEffect(() => {
    if (activeSearchIndex >= 0) document.getElementById('province-option-' + activeSearchIndex)?.scrollIntoView({block:'nearest'});
  }, [activeSearchIndex]);
  const [collectionsOpen, setCollectionsOpen] = useState(false);
  const [plannerOpen, setPlannerOpen] = useState(false);
  const [requestedSavedPlan, setRequestedSavedPlan] = useState<SavedItinerary | null>(null);
  const [pendingItinerary, setPendingItinerary] = useState<{ provinceId: string; notes: string } | null>(null);

  useEffect(() => {
    let active = true;

    const loadSession = async () => {
      try {
        const response = await fetch('/api/auth/me', { cache: 'no-store',signal:AbortSignal.timeout(10000) });
        const payload = (await response.json()) as AuthStateResponse;
        if (!response.ok) throw Error();
        if (!active) return;
        setAuthConfigured(Boolean(payload.configured));
        setUser(payload.user ?? null); setGuestMode(!payload.user);
      } catch {
        if (!active) return;
        setAuthConfigured(false);
        setUser(null);
      } finally {
        if (active) setAuthLoading(false);
      }
    };

    void loadSession();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const onNavigate = () => {
      const id = getProvinceFromUrl();
      setSelectedProvince(id);
      setSelection(readSelection(location.search));
      setKeyword(''); setActiveSearchIndex(-1); setShareMessage('');
      setPlannerOpen(false); setRequestedSavedPlan(null); setAddition(null);
      setAiOpen(false); setCollectionsOpen(false);
      if (id) setStarted(true);
    };
    window.addEventListener('popstate', onNavigate);
    return () => window.removeEventListener('popstate', onNavigate);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetch('/api/administration/aliases', { signal: controller.signal }).then(async response => {
      if (!response.ok) return;
      const payload = await response.json() as { aliases?: Array<{ alias: string; provinceId: ProvinceId }> };
      if (!controller.signal.aborted && Array.isArray(payload.aliases)) setExtraAliases(payload.aliases);
    }).catch(() => { /* Static 2025 aliases still resolve when API is unavailable. */ });
    return () => controller.abort();
  }, []);

  const filtered = useMemo(() => rank(keyword, extraAliases, items), [keyword,extraAliases,items]);
  function selectProvince(province: string, section?: Section, name?: string, replace = false) {
    if (!Object.hasOwn(provincesData, province)) return;
    setSelectedProvince(province);
    setSelection(section && name ? {section,name} : null);
    setKeyword(''); setActiveSearchIndex(-1); setShareMessage(''); setAiOpen(false);
    const url = new URL(window.location.href);
    url.searchParams.set('province', province);
    url.searchParams.delete('section'); url.searchParams.delete('item');
    if (section && name) { url.searchParams.set('section',section); url.searchParams.set('item',name); }
    if (url.href !== location.href) {
      if (replace) history.replaceState({}, '', url);
      else history.pushState({detail: Boolean(section && selectedProvince === province)}, '', url);
    }
  }
  const choose = (hit?: Hit) => {
    if (hit) selectProvince(hit.provinceId,hit.section,hit.name);
  };

  const shareProvince = async () => {
    if (!selectedProvince) return;
    const url = new URL(location.pathname, location.origin);
    url.searchParams.set('province', selectedProvince);
    if (selection) { url.searchParams.set('section',selection.section); url.searchParams.set('item',selection.name); }
    try {
      await navigator.clipboard.writeText(url.toString());
      setShareMessage('Đã sao chép liên kết');
    } catch {
      window.prompt('Sao chép liên kết', url.href);
    }
  };

  const logout = async () => {
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST' });
      if (!response.ok) throw Error();
    } catch {
      setShareMessage('Chưa đăng xuất được. Kiểm tra kết nối và thử lại.');
      return;
    }
    {
      setUser(null);
      setRequestedSavedPlan(null); setAddition(null); setTripContext('');
      setGuestMode(true);
      setAiOpen(false);
      setCollectionsOpen(false);
      setPlannerOpen(false);
      setPendingItinerary(null);
    }
  };

  const openAuth = () => {
    setGuestMode(false);
    setAiOpen(false);
  };

  // A separate admin surface; access is enforced by /api/admin, never by this UI.
  if (typeof window !== 'undefined' && window.location.pathname === '/admin') {
    return <AdminDashboard />;
  }

  let content;

  if (!started) {
    content = (
      <motion.main
        key="welcome"
        initial={{ opacity: 0, scale: 1.03 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.65 }}
        className="relative min-h-dvh w-full overflow-hidden"
      >
        <img
          src="/banner/vietnam-bg.jpg"
          alt="Phong cảnh Việt Nam"
          className="absolute inset-0 h-full w-full object-cover"
        />
        <div className="absolute inset-0 bg-black/40" />

        <div className="relative z-10 flex min-h-dvh flex-col items-center justify-center px-6 text-center text-white">
          <div className="mb-10 h-px w-[80%] bg-white/60 md:mb-16" />

          <motion.h1
            initial={{ y: 56, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            transition={{ delay: 0.15 }}
            className="text-[clamp(3rem,11vw,7.5rem)] font-black leading-none tracking-[0.12em]"
          >
            VIETNAM
          </motion.h1>

          <motion.h2
            initial={{ y: 56, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            transition={{ delay: 0.3 }}
            className="mt-3 text-[clamp(2.4rem,8vw,5.625rem)] font-black tracking-[0.08em] md:mt-6"
          >
            TRAVEL
          </motion.h2>

          <motion.button
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: 0.65 }}
            onClick={() => setStarted(true)}
            className="mt-10 rounded-full border border-white/40 bg-black/25 px-10 py-3 text-xl font-bold backdrop-blur-md transition duration-300 hover:scale-105 hover:bg-black/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white md:mt-14 md:px-14 md:py-4 md:text-3xl"
          >
            BẮT ĐẦU
          </motion.button>

          <div className="mt-12 h-px w-[55%] bg-white/60 md:mt-20" />
        </div>
      </motion.main>
    );
  } else if (authLoading) {
    content = (
      <motion.main
        key="auth-loading"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        className="flex min-h-dvh items-center justify-center bg-gray-950 text-white"
      >
        <div className="text-center">
          <LoaderCircle className="mx-auto h-8 w-8 animate-spin" aria-hidden="true" />
          <p className="mt-3 text-sm text-white/70">Đang kiểm tra hành trình của bạn...</p>
        </div>
      </motion.main>
    );
  } else if (forceRecovery || (!user && !guestMode)) {
    content = (
      <motion.div
        key="auth"
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -12 }}
        transition={{ duration: 0.45 }}
      >
        <AuthScreen
          configured={authConfigured}
          onAuthenticated={(authenticatedUser) => {
            setUser(authenticatedUser);
            setGuestMode(false);
            setForceRecovery(false);
            setAuthConfigured(true);
          }}
          onGuest={() => { setForceRecovery(false); setGuestMode(true); }}
        />
      </motion.div>
    );
  } else {
    content = (
      <motion.main
        key="main"
        initial={{ opacity: 0, y: 32 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.6 }}
        className="min-h-dvh"
      >
        <div className="flex min-h-dvh flex-col gap-5 bg-gradient-to-br from-white via-sky-50/35 to-emerald-50/30 p-4 font-sans md:flex-row md:p-6">
          <section className="flex h-[52dvh] w-full shrink-0 flex-col md:h-[calc(100dvh-3rem)] md:w-[46%]">
            <div className="relative mb-4 shrink-0 px-2">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-2xl font-bold tracking-tight text-gray-900">
                    Khám phá Việt Nam
                  </h2>
                  <p className="mt-1 text-sm text-gray-500">
                    Chọn một tỉnh thành trên bản đồ hoặc tìm kiếm theo tên
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    disabled={!selectedProvince}
                    aria-label="Sao chép liên kết chia sẻ tỉnh đang chọn"
                    title="Chia sẻ tỉnh đang chọn"
                    onClick={() => void shareProvince()}
                    className="flex h-10 w-10 items-center justify-center rounded-full border border-gray-200 bg-white text-slate-700 hover:bg-sky-50 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Share2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                  {user && (
                    <button
                      type="button"
                      aria-label="Mở hành trình của tôi"
                      onClick={() => setCollectionsOpen(true)}
                      className="flex h-10 w-10 items-center justify-center rounded-full border border-gray-200 bg-white text-slate-700 hover:bg-sky-50"
                    >
                      <Bookmark className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )}
                  <UserMenu
                    user={user}
                    guest={guestMode}
                    onLogout={logout}
                    onOpenAuth={openAuth}
                    onOpenCollections={() => setCollectionsOpen(true)}
                    onProfileUpdated={(updated) => setUser(updated)}
                  />
                </div>
              </div>
              <p role="status" aria-live="polite" className="text-xs text-emerald-700">{shareMessage}</p>
              <button
                type="button"
                disabled={!selectedProvince}
                onClick={() => setPlannerOpen(true)}
                className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-700 to-sky-700 px-4 py-2.5 text-sm font-bold text-white shadow-sm hover:from-emerald-800 hover:to-sky-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <WandSparkles className="h-4 w-4" aria-hidden="true"/>
                Lập lịch trình bằng AI
              </button>

              <label htmlFor="province-search" className="sr-only">
                Tìm tỉnh thành
              </label>
              <div className="relative mt-3">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400"
                />
                <input
                  id="province-search"
                  type="search"
                  autoComplete="off"
                  placeholder="Tìm tỉnh, địa điểm, món ăn…"
                  value={keyword}
                  onChange={(event) => { setKeyword(event.target.value); setActiveSearchIndex(-1); }}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      setKeyword('');
                      setActiveSearchIndex(-1);
                    } else if (event.key === 'ArrowDown' && filtered.length) {
                      event.preventDefault();
                      setActiveSearchIndex((index) => Math.min(index + 1, filtered.length - 1));
                    } else if (event.key === 'ArrowUp' && filtered.length) {
                      event.preventDefault();
                      setActiveSearchIndex((index) => Math.max(index - 1, 0));
                    } else if (event.key === 'Enter' && filtered.length) {
                      event.preventDefault();
                      choose(filtered[activeSearchIndex >= 0 ? activeSearchIndex : 0]);
                    }
                  }}
                  className="w-full rounded-xl border border-gray-200 bg-white/90 py-2.5 pl-9 pr-3 text-sm shadow-sm outline-none transition focus:border-sky-400 focus:ring-2 focus:ring-sky-100"
                  role="combobox"
                  aria-autocomplete="list"
                  aria-controls="province-search-results"
                  aria-expanded={Boolean(keyword)}
                  aria-activedescendant={activeSearchIndex >= 0 ? 'province-option-' + activeSearchIndex : undefined}
                />
              </div>

              {keyword && (
                <div
                  id="province-search-results"
                  role="listbox"
                  className="absolute left-2 right-2 z-30 mt-2 max-h-56 overflow-y-auto rounded-xl border border-gray-100 bg-white p-1 shadow-lg"
                >
                  {filtered.length > 0 ? (
                    filtered.map((hit, index) => (
                      <button
                        key={JSON.stringify(hit)}
                        id={'province-option-' + index}
                        type="button"
                        role="option"
                        aria-selected={activeSearchIndex === index}
                        onMouseEnter={() => setActiveSearchIndex(index)}
                        onClick={() => choose(hit)}
                        className={'block w-full rounded-lg px-3 py-2 text-left text-sm text-gray-700 transition hover:bg-sky-50 focus-visible:bg-sky-50 focus-visible:outline-none ' + (activeSearchIndex === index ? 'bg-sky-50 font-semibold' : '')}
                      >
                        {hit.name}{hit.name !== provincesData[hit.provinceId].name && ' · ' + provincesData[hit.provinceId].name}
                      </button>
                    ))
                  ) : (
                    <p className="px-3 py-2 text-sm text-gray-500">
                      {indexState === 'loading' ? 'Đang tìm…' : indexState === 'error' ? 'Chỉ tìm được theo tỉnh. Hãy thử lại.' : 'Không có kết quả phù hợp'}
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="min-h-0 flex-1">
              <VietnamMap
                selectedProvince={selectedProvince}
                onSelect={id => selectProvince(id)}
              />
            </div>
          </section>

          <section className="relative flex h-[66dvh] w-full min-w-0 flex-col md:h-[calc(100dvh-3rem)] md:flex-1">
            <div
              className={`h-full min-h-0 transition-all duration-300 ${
                aiOpen ? 'invisible scale-[0.985] opacity-0' : 'visible scale-100 opacity-100'
              }`}
              aria-hidden={aiOpen}
            >
              <ProvinceDetails key={selectedProvince} province={selectedProvince} selection={selection}
                  onDetail={(kind,name) => selectProvince(selectedProvince, kind, name)}
                  onDismiss={() => history.state?.detail ? history.back() : selectProvince(selectedProvince,undefined,undefined,true)}
                  onShare={shareProvince} shareMessage={shareMessage}
                  onAdd={name => { selectProvince(selectedProvince,undefined,undefined,true); setAddition(name); setPlannerOpen(true); }} />
            </div>

            <div className={aiOpen ? 'absolute inset-0 z-20 min-h-0' : 'contents'}>
              <TravelAiAssistant key={owner} tripContext={tripContext}
                province={selectedProvince}
                open={aiOpen}
                onToggle={() => setAiOpen((value) => !value)}
                authenticated={Boolean(user)}
                onSaveItinerary={(notes) => {
                  setPendingItinerary({ provinceId: selectedProvince, notes });
                  setCollectionsOpen(true);
                }}
              />
            </div>
          </section>
        </div>
      </motion.main>
    );
  }

  return (
    <>
      <AnimatePresence mode="wait">{content}</AnimatePresence>
      {!authLoading && selectedProvince && <AiItineraryPlanner
        key={JSON.stringify([owner,selectedProvince])} owner={owner}
        addition={addition} onConsume={() => setAddition(null)}
        onContext={setTripContext}
        onProvince={(id,item) => { setRequestedSavedPlan(item??null); setAddition(null); selectProvince(id); }}
        open={plannerOpen}
        provinceId={selectedProvince}
        authenticated={Boolean(user)}
        requestedSavedPlan={requestedSavedPlan}
        onClose={() => {
          setPlannerOpen(false); setAddition(null);
          setRequestedSavedPlan(null);
        }}
      />}
      {user && <TravelCollections
        open={collectionsOpen}
        selectedProvince={selectedProvince}
        onClose={() => setCollectionsOpen(false)}
        onSelectProvince={selectProvince}
        draftItinerary={pendingItinerary}
        onDraftConsumed={() => setPendingItinerary(null)}
        onOpenAiItinerary={(item) => {
          selectProvince(item.plan.provinceId);
          setRequestedSavedPlan(item);
          setCollectionsOpen(false);
          setPlannerOpen(true);
        }}
      />}
    </>
  );
}
