import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

const DONE_KEY = 'distributor_guide_done';

/** The guide is shown once in each browser */
export const isGuideDone = () => {
  try {
    return localStorage.getItem(DONE_KEY) === '1';
  } catch {
    return true; // storage blocked: it would come back on every page load
  }
};

interface Step {
  title: string;
  text: string;
  /** Page to open for this step */
  tab: string;
  /** data-tour value of the part to point at; without it the card is centred */
  target?: string;
}

const STEPS: Step[] = [
  {
    tab: 'dashboard', title: 'Welcome to Rainbow Distributors',
    text: 'This short guide shows how to set up the app and enter your sales each day. It takes about a minute.'
  },
  {
    tab: 'inventory', target: 'nav-inventory', title: 'Add your items first',
    text: 'Add every item with its price and the quantity you have now. Sales cannot be saved for more than the stock in the app.'
  },
  {
    tab: 'suppliers', target: 'nav-suppliers', title: 'Record new stock',
    text: 'When goods arrive from a supplier, enter them here. The quantities are added to your stock.'
  },
  {
    tab: 'customers', target: 'nav-customers', title: 'Customers and what they owe',
    text: 'Add the customers who buy on credit or by cheque. When someone pays an old bill, record the payment here.'
  },
  {
    tab: 'daily-entry', target: 'daily-bills', title: 'Each day: credit and cheque bills',
    text: 'Enter only the credit and cheque bills here, one by one. You do not need to enter cash bills.'
  },
  {
    tab: 'daily-entry', target: 'daily-totals', title: 'Then the item totals',
    text: "Type each item's total for the day from the reps' app, including the credit and cheque bills. The app works out the cash part."
  },
  {
    tab: 'daily-entry', target: 'daily-save', title: 'Check the cash and save',
    text: 'Compare the cash sales with the money in hand, then save. Stock is updated. You can open the same date again to correct it.'
  },
  {
    tab: 'cheques', target: 'nav-cheques', title: 'Follow your cheques',
    text: 'See which cheques to deposit, and mark them as cleared or bounced. A bounced cheque goes back to what the customer owes.'
  },
  {
    tab: 'dashboard', target: 'nav-dashboard', title: 'See everything on the dashboard',
    text: 'Sales, outstanding customers, cheques due and low stock are all here. To see this guide again, choose "Show guide" in the menu.'
  }
];

const GAP = 12;
const PAD = 6;

/** The matching element that is really on screen (the menu exists twice: desktop and phone) */
const findTarget = (name?: string): HTMLElement | null => {
  if (!name) return null;
  return Array.from(document.querySelectorAll<HTMLElement>(`[data-tour="${name}"]`)).find((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.right > 0 && r.left < window.innerWidth && getComputedStyle(el).visibility !== 'hidden';
  }) || null;
};

interface Box { step: number; top: number; left: number; width: number; height: number }

interface GuideTourProps {
  onNavigate: (tab: string) => void;
  onClose: () => void;
}

export const GuideTour: React.FC<GuideTourProps> = ({ onNavigate, onClose }) => {
  const [index, setIndex] = useState(0);
  const [measured, setBox] = useState<Box | null>(null);
  // Never point at the previous step's part while the next page is still opening
  const box = measured && measured.step === index ? measured : null;
  const [cardPos, setCardPos] = useState<{ top: number; left: number } | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const step = STEPS[index];
  const isLast = index === STEPS.length - 1;

  const finish = () => {
    try {
      localStorage.setItem(DONE_KEY, '1');
    } catch { /* storage blocked */ }
    onNavigate('dashboard');
    onClose();
  };
  const go = (to: number) => (to >= STEPS.length ? finish() : setIndex(Math.max(0, to)));

  // Open the step's page, bring its part into view, and keep following it while the page loads
  useEffect(() => {
    onNavigate(step.tab);
    let scrolledTo: HTMLElement | null = null;
    const measure = () => {
      const el = findTarget(step.target);
      if (el && el !== scrolledTo) {
        el.scrollIntoView({ block: 'center' });
        scrolledTo = el;
      }
      const r = el?.getBoundingClientRect();
      setBox((old) => {
        if (!r) return null;
        const same = old && old.step === index && old.top === r.top && old.left === r.left && old.width === r.width && old.height === r.height;
        return same ? old : { step: index, top: r.top, left: r.left, width: r.width, height: r.height };
      });
    };
    const first = window.setTimeout(measure, 30);
    const timer = window.setInterval(measure, 200);
    window.addEventListener('resize', measure);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
      window.removeEventListener('resize', measure);
    };
    // Only the step decides what to show; onNavigate is a new function on each render of the app
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index]);

  // Card goes beside the part, below it, or above it: the first place where it fits
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const w = card.offsetWidth;
    const h = card.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const clamp = (v: number, max: number) => Math.max(GAP, Math.min(v, max - GAP));
    if (!box) {
      setCardPos({ top: Math.max(GAP, (vh - h) / 2), left: Math.max(GAP, (vw - w) / 2) });
      return;
    }
    const right = box.left + box.width + PAD + GAP;
    const below = box.top + box.height + PAD + GAP;
    if (right + w + GAP <= vw) setCardPos({ top: clamp(box.top, vh - h), left: right });
    else if (below + h + GAP <= vh) setCardPos({ top: below, left: clamp(box.left, vw - w) });
    else setCardPos({ top: Math.max(GAP, box.top - PAD - GAP - h), left: clamp(box.left, vw - w) });
  }, [box, index]);

  // Focus once the card is placed: a hidden button cannot take focus
  const isPlaced = cardPos !== null;
  useEffect(() => {
    if (isPlaced) nextRef.current?.focus();
  }, [index, isPlaced]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') finish();
    else if (e.key === 'ArrowRight') go(index + 1);
    else if (e.key === 'ArrowLeft') go(index - 1);
    else if (e.key === 'Tab') {
      // Keep the keyboard inside the guide
      const buttons = Array.from(cardRef.current?.querySelectorAll('button') || []);
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
      e.preventDefault();
      buttons[(at + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus();
    }
  };

  // On the window, so the keys also work after a click on the dark background
  const keyRef = useRef(onKeyDown);
  keyRef.current = onKeyDown;
  useEffect(() => {
    const handle = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, []);

  return (
    <div className="fixed inset-0 z-[9000] print:hidden">
      {box ? (
        <div
          aria-hidden="true"
          className="absolute rounded-xl ring-2 ring-blue-400 pointer-events-none"
          style={{
            top: box.top - PAD, left: box.left - PAD, width: box.width + PAD * 2, height: box.height + PAD * 2,
            boxShadow: '0 0 0 9999px rgba(15, 23, 42, 0.6)'
          }}
        />
      ) : (
        <div aria-hidden="true" className="absolute inset-0 bg-slate-900/60" />
      )}

      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="guide-title"
        aria-describedby="guide-text"
        className="absolute w-[340px] max-w-[calc(100vw-24px)] bg-white rounded-2xl shadow-2xl p-5"
        style={cardPos || { top: 0, left: 0, visibility: 'hidden' }}
      >
        <p className="text-xs font-semibold text-slate-500">{index + 1} of {STEPS.length}</p>
        <h2 id="guide-title" className="text-lg font-bold text-slate-900 mt-1">{step.title}</h2>
        <p id="guide-text" className="text-sm text-slate-700 leading-relaxed mt-1.5">{step.text}</p>
        <div className="flex items-center gap-2 mt-5">
          {!isLast && (
            <button type="button" onClick={finish} className="text-sm font-semibold text-slate-600 hover:text-slate-900 py-2 mr-auto">
              Skip guide
            </button>
          )}
          {index > 0 && (
            <button type="button" onClick={() => go(index - 1)} className={`px-3.5 py-2 rounded-xl border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50 ${isLast ? 'ml-auto' : ''}`}>
              Back
            </button>
          )}
          <button ref={nextRef} type="button" onClick={() => go(index + 1)} className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold">
            {index === 0 ? 'Start' : isLast ? 'Finish' : 'Next'}
          </button>
        </div>
      </div>
    </div>
  );
};
