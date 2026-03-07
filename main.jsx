import React from 'react';
import ReactDOM from 'react-dom/client';
import { useState, useEffect, useRef, useCallback } from 'react';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
const supabase = createClient(supabaseUrl, supabaseAnonKey);




export function useAuth() {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // Check current session
    supabase.auth.getSession().then(({ data: { session } }) => {
      setUser(session?.user ?? null);
      setLoading(false);
    });

    // Listen for auth changes
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null);
      setLoading(false);
    });

    return () => subscription.unsubscribe();
  }, []);

  const signInWithGoogle = async () => {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: window.location.origin,
      },
    });
    if (error) console.error('Sign in error:', error);
  };

  const signOut = async () => {
    await supabase.auth.signOut();
    setUser(null);
  };

  return { user, loading, signInWithGoogle, signOut };
}




// Convert DB row to app format
function dbToHighlight(row) {
  return {
    id: row.id,
    text: row.text,
    context: row.context,
    box: row.box,
    lastReviewed: row.last_reviewed,
    aiPrompt: row.ai_prompt,
    highlightType: row.highlight_type,
    tags: row.tags || [],
    mastered: row.mastered,
    masteredStreak: row.mastered_streak,
    sourceId: row.source_id,
  };
}

export function useDatabase(userId) {
  const [data, setData] = useState({ collections: [], inbox: [] });
  const [loading, setLoading] = useState(true);

  // Load all data
  const loadData = useCallback(async () => {
    if (!userId) return;
    setLoading(true);

    const [colRes, srcRes, hlRes, inboxRes] = await Promise.all([
      supabase.from('collections').select('*').eq('user_id', userId).order('created_at'),
      supabase.from('sources').select('*').eq('user_id', userId).order('created_at'),
      supabase.from('highlights').select('*').eq('user_id', userId).order('created_at', { ascending: false }),
      supabase.from('inbox').select('*').eq('user_id', userId).order('captured_at', { ascending: false }),
    ]);

    const collections = (colRes.data || []).map(col => ({
      id: col.id,
      name: col.name,
      customTypes: col.custom_types || [],
      sources: (srcRes.data || [])
        .filter(s => s.collection_id === col.id)
        .map(src => ({
          id: src.id,
          title: src.title,
          author: src.author,
          type: src.type,
          highlights: (hlRes.data || [])
            .filter(h => h.source_id === src.id)
            .map(dbToHighlight),
        })),
    }));

    const inbox = (inboxRes.data || []).map(item => ({
      id: item.id,
      text: item.text,
      capturedAt: item.captured_at,
    }));

    setData({ collections, inbox });
    setLoading(false);
  }, [userId]);

  useEffect(() => { loadData(); }, [loadData]);

  // === Collections ===
  const addCollection = async (name) => {
    const { data: row, error } = await supabase
      .from('collections').insert({ user_id: userId, name, custom_types: [] }).select().single();
    if (error) { console.error(error); return null; }
    await loadData();
    return row.id;
  };

  const updateCollectionTypes = async (colId, customTypes) => {
    await supabase.from('collections').update({ custom_types: customTypes }).eq('id', colId);
    await loadData();
  };

  // === Sources ===
  const addSource = async (collectionId, title, author = '', type = 'book') => {
    const { data: row, error } = await supabase
      .from('sources').insert({ user_id: userId, collection_id: collectionId, title, author, type }).select().single();
    if (error) { console.error(error); return null; }
    await loadData();
    return row.id;
  };

  // === Highlights ===
  const addHighlight = async (sourceId, text, highlightType = 'principle', tags = []) => {
    const { error } = await supabase.from('highlights').insert({
      user_id: userId, source_id: sourceId, text,
      highlight_type: highlightType, tags, box: 1,
      mastered: false, mastered_streak: 0,
    });
    if (error) console.error(error);
    await loadData();
  };

  const addHighlightsBatch = async (sourceId, texts) => {
    const rows = texts.map(text => ({
      user_id: userId, source_id: sourceId, text,
      highlight_type: 'principle', tags: [], box: 1,
      mastered: false, mastered_streak: 0,
    }));
    const { error } = await supabase.from('highlights').insert(rows);
    if (error) console.error(error);
    await loadData();
  };

  const updateHighlight = async (id, updates) => {
    const dbUpdates = {};
    if (updates.box !== undefined) dbUpdates.box = updates.box;
    if (updates.lastReviewed !== undefined) dbUpdates.last_reviewed = updates.lastReviewed;
    if (updates.mastered !== undefined) dbUpdates.mastered = updates.mastered;
    if (updates.masteredStreak !== undefined) dbUpdates.mastered_streak = updates.masteredStreak;
    if (updates.context !== undefined) dbUpdates.context = updates.context;
    if (updates.aiPrompt !== undefined) dbUpdates.ai_prompt = updates.aiPrompt;
    if (updates.highlightType !== undefined) dbUpdates.highlight_type = updates.highlightType;
    if (updates.tags !== undefined) dbUpdates.tags = updates.tags;

    await supabase.from('highlights').update(dbUpdates).eq('id', id);
    await loadData();
  };

  const deleteHighlight = async (id) => {
    await supabase.from('highlights').delete().eq('id', id);
    await loadData();
  };

  // === Inbox ===
  const addToInbox = async (text) => {
    await supabase.from('inbox').insert({ user_id: userId, text });
    await loadData();
  };

  const addToInboxBatch = async (texts) => {
    const rows = texts.map(t => ({ user_id: userId, text: t }));
    await supabase.from('inbox').insert(rows);
    await loadData();
  };

  const sortInboxItem = async (inboxId, sourceId) => {
    // Get the inbox item text
    const item = data.inbox.find(i => i.id === inboxId);
    if (!item) return;
    // Add as highlight
    await supabase.from('highlights').insert({
      user_id: userId, source_id: sourceId, text: item.text,
      highlight_type: 'principle', tags: [], box: 1,
      mastered: false, mastered_streak: 0,
    });
    // Remove from inbox
    await supabase.from('inbox').delete().eq('id', inboxId);
    await loadData();
  };

  const deleteInboxItem = async (id) => {
    await supabase.from('inbox').delete().eq('id', id);
    await loadData();
  };

  return {
    data, loading, loadData,
    addCollection, updateCollectionTypes,
    addSource,
    addHighlight, addHighlightsBatch, updateHighlight, deleteHighlight,
    addToInbox, addToInboxBatch, sortInboxItem, deleteInboxItem,
  };
}





const C = {
  bg: "#FAFAF7", surface: "#FFFFFF", surfaceHover: "#F7F7F4",
  text: "#1A1A1A", textSoft: "#6B6B6B", textMuted: "#9C9C9C",
  accent: "#E8622F", accentSoft: "#FEF0EB",
  border: "#EBEBEB", borderSoft: "#F3F3F0",
  recall: "#2B59C3", recallSoft: "#EEF2FB",
  green: "#2D8A4E", greenSoft: "#EEFAF2",
  red: "#D44", redSoft: "#FEF0F0",
  amber: "#B8860B", amberSoft: "#FFF8E7",
  purple: "#7C3AED", purpleSoft: "#F3EFFE",
  warmGray: "#F5F4F0",
  shadow: "0 1px 3px rgba(0,0,0,0.06), 0 1px 2px rgba(0,0,0,0.04)",
  shadowLg: "0 4px 12px rgba(0,0,0,0.08), 0 1px 3px rgba(0,0,0,0.05)",
};

function LoginPage({ onSignIn }) {
  return (
    <div style={{
      minHeight: "100vh", background: C.bg,
      display: "flex", alignItems: "center", justifyContent: "center",
      fontFamily: "'Outfit', sans-serif",
    }}>
      <div style={{
        maxWidth: "400px", width: "100%", padding: "0 24px",
        animation: "fadeIn 0.5s ease",
      }}>
        {/* Logo area */}
        <div style={{ textAlign: "center", marginBottom: "40px" }}>
          <div style={{
            width: "64px", height: "64px", borderRadius: "16px",
            background: C.accentSoft, display: "flex", alignItems: "center",
            justifyContent: "center", margin: "0 auto 20px", fontSize: "28px",
          }}>📝</div>
          <h1 style={{
            fontFamily: "'Source Serif 4', serif", fontSize: "36px",
            fontWeight: 600, color: C.text, margin: "0 0 8px",
            letterSpacing: "-0.5px",
          }}>Noted</h1>
          <p style={{
            fontSize: "15px", color: C.textSoft, lineHeight: 1.5,
            maxWidth: "280px", margin: "0 auto",
          }}>
            Capture highlights from what you read.<br />
            Quiz yourself. Retain it forever.
          </p>
        </div>

        {/* Sign in card */}
        <div style={{
          background: C.surface, borderRadius: "16px",
          boxShadow: C.shadowLg, border: `1px solid ${C.border}`,
          padding: "32px 28px", textAlign: "center",
        }}>
          <p style={{
            fontSize: "13px", color: C.textMuted, marginBottom: "20px",
            lineHeight: 1.5,
          }}>
            Sign in to sync your highlights across devices
          </p>

          <button onClick={onSignIn} style={{
            width: "100%", padding: "12px 20px", borderRadius: "10px",
            border: `1px solid ${C.border}`, background: C.surface,
            cursor: "pointer", display: "flex", alignItems: "center",
            justifyContent: "center", gap: "10px", fontSize: "14px",
            fontWeight: 500, color: C.text, fontFamily: "'Outfit', sans-serif",
            transition: "all 0.15s",
            boxShadow: C.shadow,
          }}
          onMouseOver={e => e.currentTarget.style.background = C.warmGray}
          onMouseOut={e => e.currentTarget.style.background = C.surface}
          >
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
              <path d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844a4.14 4.14 0 01-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615z" fill="#4285F4"/>
              <path d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 009 18z" fill="#34A853"/>
              <path d="M3.964 10.71A5.41 5.41 0 013.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.996 8.996 0 000 9c0 1.452.348 2.827.957 4.042l3.007-2.332z" fill="#FBBC05"/>
              <path d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 00.957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58z" fill="#EA4335"/>
            </svg>
            Continue with Google
          </button>
        </div>

        {/* Footer */}
        <p style={{
          textAlign: "center", fontSize: "11px", color: C.textMuted,
          marginTop: "24px", lineHeight: 1.5,
        }}>
          Read · Capture · Retain
        </p>
      </div>
    </div>
  );
}







const DEFAULT_TYPES = [
  { id: "mental-model", label: "Mental Model", emoji: "🧠" },
  { id: "principle", label: "Principle", emoji: "📌" },
  { id: "example", label: "Example", emoji: "📖" },
  { id: "quote", label: "Quote", emoji: "💬" },
];

const SAMPLE_DATA = {
  collections: [
    {
      id: "c1", name: "UX Research",
      customTypes: [{ id: "heuristic", label: "Heuristic", emoji: "🔍" }],
      sources: [
        {
          id: "s1", title: "The Mom Test", author: "Rob Fitzpatrick", type: "book",
          highlights: [
            { id: "h1", text: "Talk about their life instead of your idea. Ask about specifics in the past instead of generics or opinions about the future.", context: "Core principle — past behavior beats future predictions", box: 1, lastReviewed: null, aiPrompt: "What does Fitzpatrick say you should focus on instead of your idea in customer conversations?", highlightType: "principle", tags: ["customer-interviews", "validation"], mastered: false, masteredStreak: 0 },
            { id: "h2", text: "Opinions are worthless. Except in very specific cases, you shouldn't be asking anyone whether they would use your product or pay for it.", context: "People can't predict their own behavior — 'would you use this?' always gets a polite yes", box: 1, lastReviewed: null, aiPrompt: "Why does Fitzpatrick say asking 'would you use this?' is a fundamentally broken question?", highlightType: "principle", tags: ["customer-interviews", "cognitive-bias"], mastered: false, masteredStreak: 0 },
            { id: "h3", text: "The measure of usefulness of an early customer conversation is whether it gives us concrete facts about our customers' lives and world views.", context: null, box: 3, lastReviewed: "2025-02-27", aiPrompt: "What is the true measure of a useful early customer conversation?", highlightType: "principle", tags: ["customer-interviews"], mastered: false, masteredStreak: 0 },
            { id: "h4", text: "If they haven't looked for ways of solving it already, they're not going to look for yours.", context: "Great filter — if they're not already trying to solve it, the pain isn't real enough", box: 2, lastReviewed: "2025-02-25", aiPrompt: "How can you tell if a customer's problem is real enough to justify building a solution?", highlightType: "principle", tags: ["validation", "problem-discovery"], mastered: false, masteredStreak: 0 },
            { id: "h5", text: "You aren't allowed to tell them what their problem is, and in return, they aren't allowed to tell you what to build.", context: null, box: 5, lastReviewed: "2025-02-15", aiPrompt: "What's the 'contract' between you and the customer in a problem interview?", highlightType: "quote", tags: ["customer-interviews"], mastered: false, masteredStreak: 2 },
          ]
        },
        {
          id: "s2", title: "Don't Make Me Think", author: "Steve Krug", type: "book",
          highlights: [
            { id: "h6", text: "People don't read pages. They scan them.", context: "Design for scanning, not reading — F-pattern, visual hierarchy", box: 4, lastReviewed: "2025-02-20", aiPrompt: "According to Krug, how do people actually consume web pages?", highlightType: "principle", tags: ["usability", "web-design"], mastered: false, masteredStreak: 0 },
            { id: "h7", text: "Get rid of half the words on each page, then get rid of half of what's left.", context: "Ruthless editing — less text = more usability", box: 5, lastReviewed: "2025-02-10", aiPrompt: "What is Krug's rule of thumb for how aggressively to cut text?", highlightType: "quote", tags: ["writing", "usability"], mastered: true, masteredStreak: 3 },
          ]
        }
      ]
    },
    {
      id: "c2", name: "Psychology",
      customTypes: [{ id: "bias", label: "Bias", emoji: "⚡" }, { id: "study", label: "Study Finding", emoji: "🔬" }],
      sources: [
        {
          id: "s3", title: "Thinking, Fast and Slow", author: "Daniel Kahneman", type: "book",
          highlights: [
            { id: "h8", text: "A reliable way to make people believe in falsehoods is frequent repetition, because familiarity is not easily distinguished from truth.", context: "The mechanism behind propaganda, advertising, political messaging", box: 1, lastReviewed: null, aiPrompt: "What mechanism does Kahneman describe for making people believe falsehoods?", highlightType: "bias", tags: ["cognitive-bias", "decision-making"], mastered: false, masteredStreak: 0 },
            { id: "h9", text: "Nothing in life is as important as you think it is, while you are thinking about it.", context: null, box: 1, lastReviewed: null, aiPrompt: null, highlightType: "mental-model", tags: ["cognitive-bias"], mastered: false, masteredStreak: 0 },
            { id: "h10", text: "We can be blind to the obvious, and we are also blind to our blindness.", context: "Meta-cognition failure — we don't know what we don't see", box: 3, lastReviewed: "2025-02-26", aiPrompt: "What 'double blindness' does Kahneman describe about human cognition?", highlightType: "quote", tags: ["cognitive-bias", "self-awareness"], mastered: false, masteredStreak: 0 },
          ]
        }
      ]
    },
    {
      id: "c3", name: "Product Strategy",
      customTypes: [{ id: "tactic", label: "Tactic", emoji: "🎯" }],
      sources: [
        {
          id: "s4", title: "Inspired", author: "Marty Cagan", type: "book",
          highlights: [
            { id: "h11", text: "The first truth is that at least half of our ideas are just not going to work. The second truth is that even with ideas that prove valuable, it typically takes several iterations to get the execution right.", context: "Humility — most ideas fail, surviving ones need iteration", box: 2, lastReviewed: "2025-02-24", aiPrompt: "What are Cagan's two 'inconvenient truths' about product ideas?", highlightType: "principle", tags: ["product-management", "iteration"], mastered: false, masteredStreak: 0 },
          ]
        }
      ]
    }
  ],
  inbox: [
    { id: "inbox1", text: "The best way to complain is to make things.", capturedAt: "2025-03-01T14:20:00" },
    { id: "inbox2", text: "If you're not embarrassed by the first version of your product, you've launched too late.", capturedAt: "2025-03-01T10:05:00" },
  ]
};

// ==================== HELPERS ====================
function getAllHighlights(collections) {
  const all = [];
  collections.forEach(col => col.sources.forEach(src => src.highlights.forEach(h => all.push({ ...h, source: src, collection: col }))));
  return all;
}
function getDueHighlights(collections) {
  const all = getAllHighlights(collections);
  const now = Date.now();
  const intervals = { 1: 0, 2: 1, 3: 3, 4: 7, 5: 14 };
  return all.filter(h => {
    if (h.mastered) return false;
    if (!h.lastReviewed) return true;
    const daysSince = (now - new Date(h.lastReviewed).getTime()) / (1000 * 60 * 60 * 24);
    return daysSince >= (intervals[h.box] || 0);
  }).sort((a, b) => a.box - b.box);
}
function getAllTags(collections) {
  const tags = new Set();
  getAllHighlights(collections).forEach(h => (h.tags || []).forEach(t => tags.add(t)));
  return [...tags].sort();
}
function getTypesForCollection(col) {
  return [...DEFAULT_TYPES, ...(col?.customTypes || [])];
}

// ==================== SHARED COMPONENTS ====================
const TypeBadge = ({ type }) => {
  const map = { book: "📖", article: "📄", video: "🎬", podcast: "🎙️" };
  return <span style={{ fontSize: "12px", opacity: 0.7 }}>{map[type] || "📖"}</span>;
};
const HighlightTypePill = ({ typeId, collection }) => {
  const types = getTypesForCollection(collection);
  const t = types.find(x => x.id === typeId);
  if (!t) return null;
  return <span style={{ fontSize: "11px", padding: "2px 7px", borderRadius: "4px", background: C.warmGray, color: C.textSoft, whiteSpace: "nowrap" }}>{t.emoji} {t.label}</span>;
};
const TagPill = ({ tag, active, onClick }) => (
  <button onClick={onClick} style={{
    fontSize: "11px", padding: "3px 8px", borderRadius: "4px",
    background: active ? C.purpleSoft : C.warmGray, color: active ? C.purple : C.textMuted,
    border: active ? `1px solid ${C.purple}30` : `1px solid transparent`,
    cursor: onClick ? "pointer" : "default", fontFamily: "'Outfit', sans-serif",
  }}>#{tag}</button>
);
const BoxIndicator = ({ box, mastered }) => {
  if (mastered) return <span style={{ fontSize: "12px" }} title="Mastered">✅</span>;
  const colors = ["", C.red, C.accent, C.amber, C.green, C.recall];
  return (
    <div style={{ display: "flex", gap: "3px", alignItems: "center" }} title={`Box ${box}`}>
      {[1, 2, 3, 4, 5].map(i => (
        <div key={i} style={{ width: i <= box ? "8px" : "6px", height: i <= box ? "8px" : "6px", borderRadius: "2px", background: i <= box ? colors[box] : C.border, transition: "all 0.3s" }} />
      ))}
    </div>
  );
};

// Toast
function Toast({ message, onDone }) {
  useEffect(() => { const t = setTimeout(onDone, 2200); return () => clearTimeout(t); }, [onDone]);
  return (
    <div style={{
      position: "fixed", bottom: "24px", left: "50%", transform: "translateX(-50%)",
      background: C.text, color: "#fff", padding: "10px 20px", borderRadius: "8px",
      fontSize: "13px", fontFamily: "'Outfit', sans-serif", fontWeight: 500,
      boxShadow: "0 4px 16px rgba(0,0,0,0.2)", zIndex: 999, animation: "fadeIn 0.2s ease",
    }}>{message}</div>
  );
}

// ==================== QUICK CAPTURE ====================
function QuickCapture({ data, db, onNudgeRecall, setToast }) {
  const [text, setText] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [showNewSource, setShowNewSource] = useState(false);
  const [newSourceName, setNewSourceName] = useState("");
  const [newSourceCollection, setNewSourceCollection] = useState("");
  const [multiMode, setMultiMode] = useState(false);
  const [sortingItem, setSortingItem] = useState(null);
  const [sortTargetSource, setSortTargetSource] = useState("");
  const allSources = data.collections.flatMap(c => c.sources.map(s => ({ ...s, collectionName: c.name, collectionId: c.id })));
  const textRef = useRef(null);
  const sessionCountRef = useRef(0);

  useEffect(() => { textRef.current?.focus(); }, []);

  const handleSave = async () => {
    if (!text.trim()) return;
    if (!sourceId && !newSourceName.trim()) {
      const items = multiMode
        ? text.split("\n").filter(l => l.trim()).map(l => ({ id: "inbox" + Date.now() + Math.random(), text: l.trim(), capturedAt: new Date().toISOString() }))
        : [{ id: "inbox" + Date.now(), text: text.trim(), capturedAt: new Date().toISOString() }];
      if (items.length === 1) await db.addToInbox(items[0].text);
      else await db.addToInboxBatch(items.map(x => x.text));
      const count = multiMode ? items.length : 1;
      sessionCountRef.current += count;
      setToast(`✓ ${count} saved to Inbox`);
      setText("");
      return;
    }

    let targetSourceId = sourceId;
    if (newSourceName.trim() && !sourceId) {
      const colId = newSourceCollection || data.collections[0]?.id;
      if (!colId) { setText(""); return; }
      targetSourceId = await db.addSource(colId, newSourceName.trim());
      if (!targetSourceId) { setText(""); return; }
      setSourceId(ns.id);
      setShowNewSource(false);
      setNewSourceName("");
    }

    const count = multiMode ? text.split("\n").filter(l => l.trim()).length : 1;
    const highlights = multiMode
      ? text.split("\n").filter(l => l.trim()).map(l => ({
        id: "h" + Date.now() + Math.random(), text: l.trim(), context: null, box: 1,
        lastReviewed: null, aiPrompt: null, highlightType: "principle", tags: [], mastered: false, masteredStreak: 0,
      }))
      : [{
        id: "h" + Date.now(), text: text.trim(), context: null, box: 1,
        lastReviewed: null, aiPrompt: null, highlightType: "principle", tags: [], mastered: false, masteredStreak: 0,
      }];

    if (count === 1) await db.addHighlight(targetSourceId, highlights[0].text);
    else await db.addHighlightsBatch(targetSourceId, highlights.map(h => h.text));
    sessionCountRef.current += count;
    const srcName = allSources.find(s => s.id === targetSourceId)?.title || newSourceName.trim();
    setToast(`✓ ${count} highlight${count > 1 ? "s" : ""} saved to ${srcName}`);
    setText("");

    if (sessionCountRef.current >= 5 && sessionCountRef.current % 5 === 0) {
      setTimeout(() => onNudgeRecall(sessionCountRef.current), 600);
    }
  };

  const handleSortInbox = async (item) => {
    if (!sortTargetSource) return;
    const h = {
      id: item.id, text: item.text, context: null, box: 1,
      lastReviewed: null, aiPrompt: null, highlightType: "principle", tags: [], mastered: false, masteredStreak: 0,
    };
    await db.sortInboxItem(item.id, sortTargetSource);
    setSortingItem(null);
    setSortTargetSource("");
    setToast(`✓ Sorted to ${allSources.find(s => s.id === sortTargetSource)?.title}`);
  };

  return (
    <div style={{ flex: 1, display: "flex", alignItems: "flex-start", justifyContent: "center", background: C.bg, padding: "48px 32px", overflowY: "auto" }}>
      <div style={{ maxWidth: "560px", width: "100%" }}>
        <div style={{ textAlign: "center", marginBottom: "28px" }}>
          <h2 style={{ fontFamily: "'Source Serif 4', serif", fontSize: "26px", fontWeight: 600, color: C.text, margin: "0 0 6px" }}>Quick Capture</h2>
          <p style={{ fontSize: "14px", color: C.textMuted }}>Pick a source, paste your highlight, done.</p>
        </div>

        <div style={{ background: C.surface, borderRadius: "14px", boxShadow: C.shadowLg, border: `1px solid ${C.border}`, overflow: "hidden" }}>
          {/* Source */}
          <div style={{ padding: "16px 20px", borderBottom: `1px solid ${C.borderSoft}` }}>
            <div style={{ fontSize: "11px", fontWeight: 600, color: C.textMuted, marginBottom: "8px", textTransform: "uppercase", letterSpacing: "0.4px", fontFamily: "'Outfit', sans-serif" }}>Source</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
              {allSources.map(s => (
                <button key={s.id} onClick={() => { setSourceId(s.id); setShowNewSource(false); setNewSourceName(""); }}
                  style={{ padding: "5px 10px", borderRadius: "6px", fontSize: "12.5px", cursor: "pointer", border: `1px solid ${sourceId === s.id ? C.accent : C.border}`, background: sourceId === s.id ? C.accentSoft : C.surface, color: sourceId === s.id ? C.accent : C.textSoft, fontFamily: "'Outfit', sans-serif", transition: "all 0.15s" }}>
                  <TypeBadge type={s.type} /> {s.title}
                </button>
              ))}
              <button onClick={() => { setShowNewSource(true); setSourceId(""); }}
                style={{ padding: "5px 10px", borderRadius: "6px", fontSize: "12.5px", cursor: "pointer", border: `1px dashed ${showNewSource ? C.accent : C.border}`, background: showNewSource ? C.accentSoft : "transparent", color: showNewSource ? C.accent : C.textMuted, fontFamily: "'Outfit', sans-serif" }}>+ New source</button>
            </div>
            {showNewSource && (
              <div style={{ marginTop: "10px", display: "flex", gap: "6px", flexWrap: "wrap" }}>
                <input autoFocus placeholder="Source name" value={newSourceName} onChange={e => setNewSourceName(e.target.value)}
                  style={{ ...inputStyle, flex: 1, minWidth: "160px", fontSize: "13px", padding: "8px 12px" }} />
                <select value={newSourceCollection} onChange={e => setNewSourceCollection(e.target.value)}
                  style={{ padding: "8px 10px", borderRadius: "8px", border: `1px solid ${C.border}`, fontSize: "12px", fontFamily: "'Outfit', sans-serif", color: C.textSoft, background: C.bg }}>
                  <option value="">Collection...</option>
                  {data.collections.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
            )}
            {!sourceId && !showNewSource && (
              <p style={{ fontSize: "11px", color: C.amber, marginTop: "8px" }}>No source selected — will save to Inbox for sorting later</p>
            )}
          </div>

          {/* Text */}
          <div style={{ padding: "16px 20px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
              <span style={{ fontSize: "11px", fontWeight: 600, color: C.textMuted, textTransform: "uppercase", letterSpacing: "0.4px", fontFamily: "'Outfit', sans-serif" }}>Highlight</span>
              <button onClick={() => setMultiMode(p => !p)}
                style={{ fontSize: "11px", padding: "2px 8px", borderRadius: "4px", cursor: "pointer", border: `1px solid ${multiMode ? C.recall : C.border}`, background: multiMode ? C.recallSoft : "transparent", color: multiMode ? C.recall : C.textMuted, fontFamily: "'Outfit', sans-serif" }}>
                {multiMode ? "✓ Multi-paste" : "Multi-paste"}
              </button>
            </div>
            <textarea ref={textRef} placeholder={multiMode ? "Paste multiple highlights, one per line..." : "Paste or type a highlight..."}
              value={text} onChange={e => setText(e.target.value)} rows={multiMode ? 6 : 3}
              onKeyDown={e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) handleSave(); }}
              style={{ ...inputStyle, fontFamily: "'Source Serif 4', serif", fontSize: "15px", lineHeight: 1.65, resize: "vertical", minHeight: multiMode ? "140px" : "80px" }} />
          </div>

          {/* Save */}
          <div style={{ padding: "0 20px 16px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontSize: "11px", color: C.textMuted }}>
              {multiMode && text.trim() ? `${text.split("\n").filter(l => l.trim()).length} highlights · ` : ""}
              ⌘+Enter to save
            </span>
            <button onClick={handleSave} disabled={!text.trim()}
              style={{ padding: "9px 24px", borderRadius: "8px", border: "none", fontSize: "14px", fontWeight: 500, background: text.trim() ? C.accent : C.border, color: "#fff", cursor: text.trim() ? "pointer" : "default", fontFamily: "'Outfit', sans-serif", transition: "all 0.15s" }}>
              {!sourceId && !newSourceName.trim() ? "Save to Inbox" : "Save"}
            </button>
          </div>
        </div>

        {/* Inbox */}
        {data.inbox.length > 0 && (
          <div style={{ marginTop: "28px" }}>
            <div style={{ fontSize: "11px", fontWeight: 600, color: C.textMuted, marginBottom: "10px", textTransform: "uppercase", letterSpacing: "0.4px", fontFamily: "'Outfit', sans-serif", display: "flex", alignItems: "center", gap: "6px" }}>
              <span style={{ background: C.amberSoft, color: C.amber, padding: "2px 6px", borderRadius: "4px", fontSize: "10px", fontWeight: 700 }}>{data.inbox.length}</span>
              Inbox — tap to sort into a source
            </div>
            {data.inbox.map(item => (
              <div key={item.id} style={{ marginBottom: "6px" }}>
                <div onClick={() => setSortingItem(sortingItem === item.id ? null : item.id)}
                  style={{ background: C.surface, border: `1px solid ${C.border}`, borderLeft: `3px solid ${C.amber}40`, borderRadius: "8px", padding: "12px 14px", cursor: "pointer", transition: "all 0.15s" }}>
                  <p style={{ fontFamily: "'Source Serif 4', serif", fontSize: "13.5px", color: C.text, margin: 0, lineHeight: 1.55 }}>"{item.text}"</p>
                </div>
                {sortingItem === item.id && (
                  <div style={{ padding: "8px 14px", background: C.warmGray, borderRadius: "0 0 8px 8px", display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap", animation: "fadeIn 0.15s ease" }}>
                    <span style={{ fontSize: "11px", color: C.textMuted }}>Move to:</span>
                    <select value={sortTargetSource} onChange={e => setSortTargetSource(e.target.value)}
                      style={{ padding: "4px 8px", borderRadius: "6px", border: `1px solid ${C.border}`, fontSize: "12px", fontFamily: "'Outfit', sans-serif", color: C.textSoft, background: C.surface }}>
                      <option value="">Pick source...</option>
                      {allSources.map(s => <option key={s.id} value={s.id}>{s.title} ({s.collectionName})</option>)}
                    </select>
                    <button onClick={() => handleSortInbox(item)} disabled={!sortTargetSource}
                      style={{ ...smallBtn(sortTargetSource ? C.accent : C.border, "#fff"), padding: "4px 12px", fontSize: "11px" }}>Sort</button>
                    <button onClick={async () => {
                      await db.deleteInboxItem(item.id);
                      setSortingItem(null);
                    }} style={{ ...smallBtn("transparent", C.red), padding: "4px 8px", fontSize: "11px" }}>Discard</button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ==================== NOTES VIEW ====================
function NotesView({ data, db, selectedSource, setSelectedSource, selectedCollection, setSelectedCollection, selectedTag, setSelectedTag, setToast }) {
  const [addingHighlight, setAddingHighlight] = useState(false);
  const [newText, setNewText] = useState("");
  const [newType, setNewType] = useState("principle");
  const [newTags, setNewTags] = useState("");
  const [addingSource, setAddingSource] = useState(null);
  const [newSource, setNewSource] = useState({ title: "", author: "", type: "book" });
  const [addingType, setAddingType] = useState(false);
  const [newTypeLabel, setNewTypeLabel] = useState("");
  const [newTypeEmoji, setNewTypeEmoji] = useState("📎");
  const [addingCollection, setAddingCollection] = useState(false);
  const [newCollectionName, setNewCollectionName] = useState("");
  const textRef = useRef(null);

  const currentSource = selectedSource ? data.collections.flatMap(c => c.sources).find(s => s.id === selectedSource) : null;
  const currentCollection = selectedCollection ? data.collections.find(c => c.id === selectedCollection) : null;
  const totalHighlights = data.collections.reduce((sum, c) => sum + c.sources.reduce((s2, src) => s2 + src.highlights.length, 0), 0);
  const masteredCount = getAllHighlights(data.collections).filter(h => h.mastered).length;
  const dueCount = getDueHighlights(data.collections).length;
  const allTags = getAllTags(data.collections);
  const tagHighlights = selectedTag ? getAllHighlights(data.collections).filter(h => (h.tags || []).includes(selectedTag)) : [];
  const boxDist = [0, 0, 0, 0, 0];
  getAllHighlights(data.collections).forEach(h => { if (!h.mastered) boxDist[h.box - 1]++; });
  const totalActive = boxDist.reduce((a, b) => a + b, 0);
  const box1Pct = totalActive > 0 ? Math.round((boxDist[0] / totalActive) * 100) : 0;

  const deleteHighlight = async (hId) => {
    await db.deleteHighlight(hId);
    setToast("Highlight removed");
  };

  return (
    <div style={{ display: "flex", flex: 1, overflow: "hidden" }}>
      {/* Sidebar */}
      <div style={{ width: "280px", minWidth: "280px", borderRight: `1px solid ${C.border}`, display: "flex", flexDirection: "column", background: C.surface }}>
        {/* Readiness Dashboard */}
        <div style={{ padding: "16px 18px", borderBottom: `1px solid ${C.borderSoft}`, background: C.warmGray }}>
          <div style={{ display: "flex", gap: "14px", marginBottom: "10px" }}>
            <div><div style={{ fontSize: "18px", fontWeight: 600, fontFamily: "'Outfit', sans-serif" }}>{totalHighlights}</div><div style={{ fontSize: "10px", color: C.textMuted }}>total</div></div>
            <div><div style={{ fontSize: "18px", fontWeight: 600, fontFamily: "'Outfit', sans-serif", color: dueCount > 0 ? C.recall : C.green }}>{dueCount}</div><div style={{ fontSize: "10px", color: C.textMuted }}>due</div></div>
            <div><div style={{ fontSize: "18px", fontWeight: 600, fontFamily: "'Outfit', sans-serif", color: C.green }}>{masteredCount}</div><div style={{ fontSize: "10px", color: C.textMuted }}>mastered</div></div>
          </div>
          {totalActive > 0 && (
            <>
              <div style={{ display: "flex", height: "6px", borderRadius: "3px", overflow: "hidden", gap: "1px" }}>
                {[C.red, C.accent, C.amber, C.green, C.recall].map((color, i) => (
                  <div key={i} style={{ flex: boxDist[i], background: color, transition: "flex 0.3s", minWidth: boxDist[i] > 0 ? "4px" : 0 }} />
                ))}
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", marginTop: "4px" }}>
                <span style={{ fontSize: "9px", color: C.textMuted }}>Box 1</span>
                <span style={{ fontSize: "9px", color: C.textMuted }}>Box 5</span>
              </div>
              {box1Pct > 50 && (
                <p style={{ fontSize: "10.5px", color: C.amber, marginTop: "8px", lineHeight: 1.4 }}>
                  ⚠ {box1Pct}% of highlights in Box 1 — consider reviewing before adding more
                </p>
              )}
            </>
          )}
        </div>

        {/* Concepts */}
        {allTags.length > 0 && (
          <div style={{ padding: "12px 14px", borderBottom: `1px solid ${C.borderSoft}` }}>
            <div style={{ fontSize: "10px", fontWeight: 600, color: C.textMuted, marginBottom: "8px", textTransform: "uppercase", letterSpacing: "0.5px", fontFamily: "'Outfit', sans-serif" }}>Concepts</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
              {allTags.map(tag => (
                <TagPill key={tag} tag={tag} active={selectedTag === tag}
                  onClick={() => { setSelectedTag(selectedTag === tag ? null : tag); setSelectedSource(null); }} />
              ))}
            </div>
          </div>
        )}

        {/* Collections */}
        <div style={{ flex: 1, overflowY: "auto", padding: "10px 10px" }}>
          {data.collections.map(col => {
            const colHighlights = col.sources.reduce((s, src) => s + src.highlights.length, 0);
            const colMastered = col.sources.reduce((s, src) => s + src.highlights.filter(h => h.mastered).length, 0);
            const pct = colHighlights > 0 ? Math.round((colMastered / colHighlights) * 100) : 0;
            return (
              <div key={col.id} style={{ marginBottom: "6px" }}>
                <div onClick={() => { setSelectedCollection(col.id); setSelectedSource(null); setSelectedTag(null); }}
                  style={{ padding: "8px 10px", borderRadius: "6px", cursor: "pointer", background: selectedCollection === col.id && !selectedSource && !selectedTag ? C.accentSoft : "transparent", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span style={{ fontSize: "11.5px", fontWeight: 600, letterSpacing: "0.4px", textTransform: "uppercase", color: selectedCollection === col.id && !selectedSource && !selectedTag ? C.accent : C.textSoft, fontFamily: "'Outfit', sans-serif" }}>{col.name}</span>
                  <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                    {colHighlights > 0 && <span style={{ fontSize: "10px", color: C.green }}>{pct}%</span>}
                    <button onClick={(e) => { e.stopPropagation(); setAddingSource(col.id); }}
                      style={{ background: "none", border: "none", cursor: "pointer", color: C.textMuted, fontSize: "15px", padding: "0 2px", lineHeight: 1 }}>+</button>
                  </div>
                </div>
                {addingSource === col.id && (
                  <div style={{ padding: "8px 10px 12px", animation: "fadeIn 0.15s ease" }}>
                    <input placeholder="Title" value={newSource.title} onChange={e => setNewSource(p => ({ ...p, title: e.target.value }))} style={{ ...inputStyle, fontSize: "13px", padding: "7px 10px", marginBottom: "6px" }} autoFocus />
                    <input placeholder="Author (optional)" value={newSource.author} onChange={e => setNewSource(p => ({ ...p, author: e.target.value }))} style={{ ...inputStyle, fontSize: "13px", padding: "7px 10px", marginBottom: "6px" }} />
                    <div style={{ display: "flex", gap: "4px", marginBottom: "8px" }}>
                      {["book", "article", "video", "podcast"].map(t => (
                        <button key={t} onClick={() => setNewSource(p => ({ ...p, type: t }))}
                          style={{ padding: "4px 8px", borderRadius: "4px", fontSize: "11px", cursor: "pointer", border: `1px solid ${newSource.type === t ? C.accent : C.border}`, background: newSource.type === t ? C.accentSoft : "transparent", color: newSource.type === t ? C.accent : C.textMuted, fontFamily: "'Outfit', sans-serif" }}>{t}</button>
                      ))}
                    </div>
                    <div style={{ display: "flex", gap: "6px" }}>
                      <button onClick={async () => { if (!newSource.title.trim()) return; const sid = await db.addSource(col.id, newSource.title.trim(), newSource.author.trim(), newSource.type); setNewSource({ title: "", author: "", type: "book" }); setAddingSource(null); if (sid) { setSelectedSource(sid); setSelectedCollection(col.id); setSelectedTag(null); } }} style={{ ...smallBtn(C.accent, "#fff"), flex: 1 }}>Add</button>
                      <button onClick={() => setAddingSource(null)} style={{ ...smallBtn("transparent", C.textMuted), border: `1px solid ${C.border}`, flex: 1 }}>Cancel</button>
                    </div>
                  </div>
                )}
                {col.sources.map(src => {
                  const m = src.highlights.filter(h => h.mastered).length;
                  return (
                    <div key={src.id} onClick={() => { setSelectedSource(src.id); setSelectedCollection(col.id); setSelectedTag(null); }}
                      style={{ padding: "8px 10px 8px 20px", borderRadius: "6px", cursor: "pointer", background: selectedSource === src.id ? C.accentSoft : "transparent", borderLeft: selectedSource === src.id ? `2px solid ${C.accent}` : "2px solid transparent", transition: "all 0.15s", marginBottom: "1px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "5px" }}>
                        <TypeBadge type={src.type} />
                        <span style={{ fontSize: "13px", color: C.text, fontFamily: "'Source Serif 4', serif", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>{src.title}</span>
                      </div>
                      <div style={{ fontSize: "10.5px", color: C.textMuted, marginTop: "2px", paddingLeft: "18px", display: "flex", gap: "6px" }}>
                        <span>{src.highlights.length} highlight{src.highlights.length !== 1 ? "s" : ""}</span>
                        {m > 0 && <span style={{ color: C.green }}>· {m} mastered</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })}

          {/* Add Collection */}
          {!addingCollection ? (
            <button onClick={() => setAddingCollection(true)}
              style={{ width: "100%", padding: "10px", background: "transparent", border: `1px dashed ${C.border}`, borderRadius: "6px", cursor: "pointer", fontFamily: "'Outfit', sans-serif", fontSize: "12px", color: C.textMuted, marginTop: "8px" }}>
              + New collection
            </button>
          ) : (
            <div style={{ padding: "8px 0", animation: "fadeIn 0.15s ease", marginTop: "8px" }}>
              <input autoFocus placeholder="Collection name" value={newCollectionName} onChange={e => setNewCollectionName(e.target.value)}
                onKeyDown={async (e) => {
                  if (e.key === "Enter" && newCollectionName.trim()) {
                    const cid = await db.addCollection(newCollectionName.trim());
                    setNewCollectionName(""); setAddingCollection(false); if (cid) { setSelectedCollection(cid); setSelectedSource(null); setSelectedTag(null); }
                  }
                }}
                style={{ ...inputStyle, fontSize: "13px", padding: "7px 10px", marginBottom: "6px" }} />
              <div style={{ display: "flex", gap: "6px" }}>
                <button onClick={async () => {
                  if (!newCollectionName.trim()) return;
                  const cid = await db.addCollection(newCollectionName.trim());
                  setNewCollectionName(""); setAddingCollection(false); if (cid) { setSelectedCollection(cid); setSelectedSource(null); setSelectedTag(null); }
                }} style={{ ...smallBtn(C.accent, "#fff"), flex: 1 }}>Create</button>
                <button onClick={() => { setAddingCollection(false); setNewCollectionName(""); }}
                  style={{ ...smallBtn("transparent", C.textMuted), border: `1px solid ${C.border}`, flex: 1 }}>Cancel</button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Main */}
      <div style={{ flex: 1, overflowY: "auto", background: C.bg }}>
        {selectedTag ? (
          <div style={{ maxWidth: "680px", margin: "0 auto", padding: "32px 24px" }}>
            <div style={{ marginBottom: "24px" }}>
              <span style={{ fontSize: "11px", color: C.purple, textTransform: "uppercase", letterSpacing: "0.5px", fontWeight: 600, fontFamily: "'Outfit', sans-serif" }}>Concept</span>
              <h2 style={{ fontFamily: "'Source Serif 4', serif", fontSize: "28px", fontWeight: 600, color: C.text, margin: "4px 0" }}>#{selectedTag}</h2>
              <p style={{ fontSize: "13px", color: C.textMuted }}>{tagHighlights.length} highlights across {new Set(tagHighlights.map(h => h.source.id)).size} sources</p>
            </div>
            {tagHighlights.map(h => (
              <div key={h.id} style={{ background: C.surface, border: `1px solid ${C.borderSoft}`, borderRadius: "10px", padding: "16px 18px", marginBottom: "10px", boxShadow: C.shadow, borderLeft: `3px solid ${C.purple}25` }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "10px", marginBottom: "6px" }}>
                  <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
                    <TypeBadge type={h.source.type} />
                    <span style={{ fontSize: "11.5px", color: C.textMuted, fontFamily: "'Outfit', sans-serif" }}>{h.source.title}</span>
                    <HighlightTypePill typeId={h.highlightType} collection={h.collection} />
                  </div>
                  <BoxIndicator box={h.box} mastered={h.mastered} />
                </div>
                <p style={{ fontFamily: "'Source Serif 4', serif", fontSize: "15px", lineHeight: 1.6, color: C.text, margin: 0 }}>"{h.text}"</p>
                {h.context && <p style={{ fontSize: "12.5px", color: C.textSoft, marginTop: "8px", fontStyle: "italic", paddingLeft: "12px", borderLeft: `2px solid ${C.borderSoft}` }}>{h.context}</p>}
              </div>
            ))}
          </div>
        ) : !currentSource ? (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100%", flexDirection: "column", gap: "8px" }}>
            <div style={{ fontSize: "40px", opacity: 0.3 }}>📚</div>
            <p style={{ fontFamily: "'Source Serif 4', serif", fontSize: "20px", color: C.textSoft }}>{data.collections.length === 0 ? "Create a collection to get started" : "Select a source to view highlights"}</p>
            <p style={{ fontSize: "13px", color: C.textMuted }}>or click a concept tag to browse across sources</p>
          </div>
        ) : (
          <div style={{ maxWidth: "680px", margin: "0 auto", padding: "32px 24px" }}>
            {/* Source header */}
            <div style={{ marginBottom: "24px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "4px" }}>
                <TypeBadge type={currentSource.type} />
                <span style={{ fontSize: "11px", color: C.textMuted, textTransform: "uppercase", letterSpacing: "0.5px", fontFamily: "'Outfit', sans-serif" }}>{currentCollection?.name}</span>
              </div>
              <h2 style={{ fontFamily: "'Source Serif 4', serif", fontSize: "28px", fontWeight: 600, color: C.text, margin: "0 0 4px", lineHeight: 1.2 }}>{currentSource.title}</h2>
              {currentSource.author && <p style={{ fontFamily: "'Outfit', sans-serif", fontSize: "14px", color: C.textSoft, margin: "0 0 8px" }}>by {currentSource.author}</p>}
              {currentSource.highlights.length > 0 && (() => {
                const m = currentSource.highlights.filter(h => h.mastered).length;
                const pct = Math.round((m / currentSource.highlights.length) * 100);
                return (
                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <div style={{ width: "80px", height: "4px", borderRadius: "2px", background: C.border, overflow: "hidden" }}>
                      <div style={{ width: `${pct}%`, height: "100%", background: C.green, borderRadius: "2px" }} />
                    </div>
                    <span style={{ fontSize: "12px", color: C.green, fontWeight: 500 }}>{pct}% retained</span>
                  </div>
                );
              })()}
            </div>

            {/* Add Highlight */}
            {!addingHighlight ? (
              <button onClick={() => { setAddingHighlight(true); setTimeout(() => textRef.current?.focus(), 50); }}
                style={{ width: "100%", padding: "14px 18px", background: C.surface, border: `1px dashed ${C.border}`, borderRadius: "10px", cursor: "pointer", textAlign: "left", fontFamily: "'Outfit', sans-serif", fontSize: "14px", color: C.textMuted, marginBottom: "24px" }}>+ Add a highlight...</button>
            ) : (
              <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: "12px", padding: "18px", marginBottom: "24px", boxShadow: C.shadow }}>
                <textarea ref={textRef} placeholder="Paste or type a highlight..." value={newText} onChange={e => setNewText(e.target.value)} rows={3}
                  style={{ ...inputStyle, fontFamily: "'Source Serif 4', serif", fontSize: "15px", lineHeight: 1.65, resize: "vertical", minHeight: "76px" }} />
                <div style={{ marginTop: "12px" }}>
                  <div style={{ fontSize: "11px", fontWeight: 600, color: C.textMuted, marginBottom: "6px", textTransform: "uppercase", letterSpacing: "0.4px", fontFamily: "'Outfit', sans-serif" }}>Type</div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                    {getTypesForCollection(currentCollection).map(t => (
                      <button key={t.id} onClick={() => setNewType(t.id)}
                        style={{ padding: "5px 10px", borderRadius: "6px", fontSize: "12px", cursor: "pointer", border: `1px solid ${newType === t.id ? C.accent : C.border}`, background: newType === t.id ? C.accentSoft : "transparent", color: newType === t.id ? C.accent : C.textSoft, fontFamily: "'Outfit', sans-serif" }}>{t.emoji} {t.label}</button>
                    ))}
                    {!addingType ? (
                      <button onClick={() => setAddingType(true)} style={{ padding: "5px 10px", borderRadius: "6px", fontSize: "12px", cursor: "pointer", border: `1px dashed ${C.border}`, background: "transparent", color: C.textMuted, fontFamily: "'Outfit', sans-serif" }}>+ Custom</button>
                    ) : (
                      <div style={{ display: "flex", gap: "4px", alignItems: "center" }}>
                        <input value={newTypeEmoji} onChange={e => setNewTypeEmoji(e.target.value)} style={{ width: "32px", padding: "5px", textAlign: "center", borderRadius: "6px", border: `1px solid ${C.border}`, fontSize: "14px" }} />
                        <input placeholder="Label" value={newTypeLabel} onChange={e => setNewTypeLabel(e.target.value)} autoFocus
                          style={{ width: "100px", padding: "5px 8px", borderRadius: "6px", border: `1px solid ${C.border}`, fontSize: "12px", fontFamily: "'Outfit', sans-serif" }} />
                        <button onClick={async () => { if (!newTypeLabel.trim()) return; const ct = { id: newTypeLabel.toLowerCase().replace(/\s+/g, "-"), label: newTypeLabel.trim(), emoji: newTypeEmoji || "📎" }; const existing = currentCollection?.customTypes || []; await db.updateCollectionTypes(currentCollection.id, [...existing, ct]); setNewType(ct.id); setNewTypeLabel(""); setNewTypeEmoji("📎"); setAddingType(false); }} style={{ ...smallBtn(C.accent, "#fff"), padding: "5px 10px", fontSize: "11px" }}>Add</button>
                        <button onClick={() => { setAddingType(false); setNewTypeLabel(""); }} style={{ ...smallBtn("transparent", C.textMuted), padding: "5px 8px", fontSize: "11px" }}>✕</button>
                      </div>
                    )}
                  </div>
                </div>
                <div style={{ marginTop: "12px" }}>
                  <div style={{ fontSize: "11px", fontWeight: 600, color: C.textMuted, marginBottom: "6px", textTransform: "uppercase", letterSpacing: "0.4px", fontFamily: "'Outfit', sans-serif" }}>Concept Tags</div>
                  <input placeholder="e.g. cognitive-bias, validation (comma separated)" value={newTags} onChange={e => setNewTags(e.target.value)}
                    style={{ ...inputStyle, fontSize: "12.5px", padding: "7px 10px" }} />
                </div>
                <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "14px" }}>
                  <button onClick={() => { setAddingHighlight(false); setNewText(""); setNewTags(""); }} style={smallBtn("transparent", C.textMuted)}>Cancel</button>
                  <button onClick={async () => {
                    if (!newText.trim()) return;
                    const tags = newTags.split(",").map(t => t.trim().toLowerCase().replace(/\s+/g, "-")).filter(Boolean);
                    await db.addHighlight(currentSource.id, newText.trim(), newType, tags);
                    setNewText(""); setNewTags(""); setAddingHighlight(false); setToast("✓ Highlight saved");
                  }} disabled={!newText.trim()} style={smallBtn(newText.trim() ? C.accent : C.border, "#fff")}>Save highlight</button>
                </div>
              </div>
            )}

            {/* Highlights List */}
            {currentSource.highlights.length === 0 ? (
              <div style={{ textAlign: "center", padding: "48px 20px" }}>
                <div style={{ fontSize: "32px", opacity: 0.3, marginBottom: "12px" }}>✨</div>
                <p style={{ fontFamily: "'Source Serif 4', serif", fontSize: "18px", color: C.textSoft }}>No highlights yet</p>
                <p style={{ fontSize: "13px", color: C.textMuted }}>Start capturing what resonates with you</p>
              </div>
            ) : (
              currentSource.highlights.map((h, i) => (
                <div key={h.id} style={{
                  background: C.surface, border: `1px solid ${C.borderSoft}`, borderRadius: "10px", padding: "16px 18px", marginBottom: "10px", boxShadow: C.shadow,
                  borderLeft: h.mastered ? `3px solid ${C.green}40` : `3px solid ${[C.red, C.accent, C.amber, C.green, C.recall][h.box - 1]}20`,
                  opacity: h.mastered ? 0.75 : 1, animation: "fadeIn 0.2s ease", animationDelay: `${i * 0.03}s`, animationFillMode: "both",
                }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "10px", marginBottom: "4px" }}>
                    <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
                      <HighlightTypePill typeId={h.highlightType} collection={currentCollection} />
                      {(h.tags || []).map(tag => <TagPill key={tag} tag={tag} onClick={() => { setSelectedTag(tag); setSelectedSource(null); }} />)}
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                      <BoxIndicator box={h.box} mastered={h.mastered} />
                      <button onClick={async () => { if (confirm("Delete this highlight?")) await deleteHighlight(h.id); }}
                        style={{ background: "none", border: "none", cursor: "pointer", color: C.textMuted, fontSize: "14px", opacity: 0.4, padding: "0 2px", lineHeight: 1 }} title="Delete">×</button>
                    </div>
                  </div>
                  <p style={{ fontFamily: "'Source Serif 4', serif", fontSize: "15.5px", lineHeight: 1.65, color: C.text, margin: "8px 0 0" }}>"{h.text}"</p>
                  {h.context && <p style={{ fontSize: "12.5px", color: C.textSoft, marginTop: "8px", fontStyle: "italic", paddingLeft: "12px", borderLeft: `2px solid ${C.borderSoft}` }}>{h.context}</p>}
                  {!h.context && <p style={{ fontSize: "11px", color: C.amber, marginTop: "8px" }}>⚠ Needs context — will be asked at first review</p>}
                  {h.aiPrompt && (
                    <div style={{ marginTop: "10px", padding: "8px 10px", background: C.recallSoft, borderRadius: "6px", display: "flex", alignItems: "flex-start", gap: "8px" }}>
                      <span style={{ fontSize: "12px" }}>🧠</span>
                      <p style={{ fontSize: "12px", color: C.recall, margin: 0, lineHeight: 1.45, flex: 1 }}>You'll be asked: {h.aiPrompt}</p>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ==================== RECALL VIEW ====================
function RecallView({ data, db }) {
  const [filter, setFilter] = useState("all");
  const [filterValue, setFilterValue] = useState(null);
  const [cards, setCards] = useState([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [sessionResults, setSessionResults] = useState([]);
  const [sessionDone, setSessionDone] = useState(false);
  const [contextPhase, setContextPhase] = useState(false);
  const [contextInput, setContextInput] = useState("");
  const [initialized, setInitialized] = useState(false);
  const needsContext = useRef(false);

  useEffect(() => {
    let pool;
    if (filter === "all") pool = getDueHighlights(data.collections);
    else if (filter === "collection") {
      const col = data.collections.find(c => c.id === filterValue);
      pool = col ? getDueHighlights([col]) : [];
    } else if (filter === "source") {
      const all = getAllHighlights(data.collections).filter(h => h.source.id === filterValue && !h.mastered);
      const due = getDueHighlights(data.collections).filter(h => h.source.id === filterValue);
      pool = due.length > 0 ? due : all;
    } else if (filter === "tag") {
      pool = getDueHighlights(data.collections).filter(h => (h.tags || []).includes(filterValue));
    }
    setCards(pool || []);
    setCurrentIndex(0); setRevealed(false); setSessionResults([]); setSessionDone(false); setContextPhase(false); setContextInput("");
    setInitialized(true);
  }, [filter, filterValue]);

  const card = cards[currentIndex];

  // Check if current card needs context
  useEffect(() => {
    if (card) needsContext.current = !card.context && !card.lastReviewed;
  }, [currentIndex, card]);

  // Keyboard shortcuts
  useEffect(() => {
    const handler = (e) => {
      if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.tagName === "SELECT") return;
      if (sessionDone || !card) return;
      if (contextPhase || (needsContext.current && !revealed)) return;

      if (e.code === "Space" && !revealed) { e.preventDefault(); setRevealed(true); }
      if (e.code === "ArrowLeft" && revealed) { e.preventDefault(); handleAssess(false); }
      if (e.code === "ArrowRight" && revealed) { e.preventDefault(); handleAssess(true); }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  });

  const handleAssess = async (got) => {
    const c = cards[currentIndex];
    setSessionResults(prev => [...prev, { ...c, got }]);
    const newBox = got ? Math.min(c.box + 1, 5) : 1;
    const newStreak = got && c.box === 5 ? c.masteredStreak + 1 : 0;
    await db.updateHighlight(c.id, {
      box: newBox, lastReviewed: new Date().toISOString().split("T")[0],
      masteredStreak: newStreak, mastered: newStreak >= 3,
    });
    if (currentIndex >= cards.length - 1) setSessionDone(true);
    else { setCurrentIndex(p => p + 1); setRevealed(false); setContextPhase(false); setContextInput(""); needsContext.current = false; }
  };

  const handleContextSubmit = async () => {
    if (contextInput.trim()) {
      await db.updateHighlight(card.id, { context: contextInput.trim() });
    }
    needsContext.current = false;
    setContextPhase(true); // move past context gate
  };

  const allSources = data.collections.flatMap(c => c.sources.map(s => ({ ...s, collectionName: c.name })));
  const allTags = getAllTags(data.collections);
  const gotCount = sessionResults.filter(r => r.got).length;
  const missedCount = sessionResults.filter(r => !r.got).length;
  const newlyMastered = sessionResults.filter(r => r.got && r.box === 5 && r.masteredStreak >= 2);

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", background: C.bg }}>
      {/* Filters */}
      <div style={{ padding: "12px 24px", borderBottom: `1px solid ${C.border}`, background: C.surface, display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
        <span style={{ fontSize: "11px", fontWeight: 600, color: C.textMuted, letterSpacing: "0.4px", textTransform: "uppercase", fontFamily: "'Outfit', sans-serif" }}>REVIEWING:</span>
        <button onClick={() => { setFilter("all"); setFilterValue(null); }} style={pillStyle(filter === "all")}>🔄 Due ({getDueHighlights(data.collections).length})</button>
        {data.collections.map(col => <button key={col.id} onClick={() => { setFilter("collection"); setFilterValue(col.id); }} style={pillStyle(filter === "collection" && filterValue === col.id)}>{col.name}</button>)}
        <select value={filter === "source" ? filterValue : ""} onChange={e => { if (e.target.value) { setFilter("source"); setFilterValue(e.target.value); } }}
          style={{ padding: "5px 8px", borderRadius: "6px", border: `1px solid ${C.border}`, fontSize: "12px", fontFamily: "'Outfit', sans-serif", color: C.textSoft, background: C.surface, cursor: "pointer" }}>
          <option value="">Source...</option>
          {allSources.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}
        </select>
        <select value={filter === "tag" ? filterValue : ""} onChange={e => { if (e.target.value) { setFilter("tag"); setFilterValue(e.target.value); } }}
          style={{ padding: "5px 8px", borderRadius: "6px", border: `1px solid ${C.border}`, fontSize: "12px", fontFamily: "'Outfit', sans-serif", color: C.textSoft, background: C.surface, cursor: "pointer" }}>
          <option value="">Concept...</option>
          {allTags.map(t => <option key={t} value={t}>#{t}</option>)}
        </select>
      </div>

      {/* Content */}
      <div style={{ flex: 1, overflowY: "auto", display: "flex", alignItems: "center", justifyContent: "center", padding: "32px 24px" }}>
        {!initialized ? null : cards.length === 0 ? (
          <div style={{ textAlign: "center" }}>
            <div style={{ fontSize: "48px", marginBottom: "16px", opacity: 0.35 }}>🎉</div>
            <p style={{ fontFamily: "'Source Serif 4', serif", fontSize: "22px", color: C.text, marginBottom: "6px" }}>You're all caught up!</p>
            <p style={{ fontSize: "14px", color: C.textMuted, maxWidth: "360px", lineHeight: 1.5 }}>No highlights due. Select a specific source or concept to drill.</p>
          </div>
        ) : sessionDone ? (
          <div style={{ textAlign: "center", maxWidth: "440px" }}>
            <div style={{ fontSize: "48px", marginBottom: "16px" }}>{gotCount / sessionResults.length >= 0.8 ? "🧠" : gotCount / sessionResults.length >= 0.5 ? "💪" : "📖"}</div>
            <p style={{ fontFamily: "'Source Serif 4', serif", fontSize: "28px", color: C.text, margin: "0 0 4px" }}>Session complete</p>
            <p style={{ fontSize: "14px", color: C.textMuted, marginBottom: "24px" }}>{sessionResults.length} cards reviewed</p>
            <div style={{ display: "flex", gap: "16px", justifyContent: "center", marginBottom: "24px" }}>
              <div style={{ background: C.greenSoft, borderRadius: "10px", padding: "14px 24px" }}>
                <div style={{ fontSize: "26px", fontWeight: 700, color: C.green, fontFamily: "'Outfit', sans-serif" }}>{gotCount}</div>
                <div style={{ fontSize: "11px", color: C.green }}>Got it</div>
              </div>
              <div style={{ background: C.redSoft, borderRadius: "10px", padding: "14px 24px" }}>
                <div style={{ fontSize: "26px", fontWeight: 700, color: C.red, fontFamily: "'Outfit', sans-serif" }}>{missedCount}</div>
                <div style={{ fontSize: "11px", color: C.red }}>Missed</div>
              </div>
            </div>
            {newlyMastered.length > 0 && (
              <div style={{ background: C.greenSoft, borderRadius: "8px", padding: "10px 14px", marginBottom: "16px", border: `1px solid ${C.green}20` }}>
                <p style={{ fontSize: "13px", color: C.green, margin: 0, fontWeight: 500 }}>🎓 {newlyMastered.length} highlight{newlyMastered.length > 1 ? "s" : ""} graduated to Mastered!</p>
              </div>
            )}
            {missedCount > 0 && (
              <div style={{ textAlign: "left", marginBottom: "24px" }}>
                <p style={{ fontSize: "11px", fontWeight: 600, color: C.textMuted, marginBottom: "8px", textTransform: "uppercase", letterSpacing: "0.4px", fontFamily: "'Outfit', sans-serif" }}>Back to Box 1 — will resurface soon:</p>
                {sessionResults.filter(r => !r.got).map(r => (
                  <div key={r.id} style={{ padding: "8px 12px", background: C.redSoft, borderRadius: "6px", marginBottom: "4px", borderLeft: `3px solid ${C.red}30` }}>
                    <p style={{ fontFamily: "'Source Serif 4', serif", fontSize: "12.5px", color: C.text, margin: 0, lineHeight: 1.4 }}>"{r.text.length > 80 ? r.text.slice(0, 80) + "…" : r.text}"</p>
                    <p style={{ fontSize: "10px", color: C.textMuted, margin: "3px 0 0" }}>{r.source.title}</p>
                  </div>
                ))}
              </div>
            )}
            <button onClick={() => { setCurrentIndex(0); setRevealed(false); setSessionResults([]); setSessionDone(false); setContextPhase(false); setContextInput(""); }}
              style={{ ...smallBtn(C.recall, "#fff"), padding: "10px 28px", fontSize: "14px" }}>New session</button>
          </div>
        ) : (
          <div style={{ maxWidth: "560px", width: "100%" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "16px" }}>
              <span style={{ fontSize: "12px", color: C.recall, fontWeight: 600, fontFamily: "'Outfit', sans-serif" }}>{currentIndex + 1} / {cards.length}</span>
              <div style={{ display: "flex", gap: "8px" }}>
                <span style={{ fontSize: "11px", color: C.green }}>✓ {gotCount}</span>
                <span style={{ fontSize: "11px", color: C.red }}>✗ {missedCount}</span>
              </div>
            </div>
            <div style={{ height: "3px", background: C.border, borderRadius: "2px", marginBottom: "20px", overflow: "hidden" }}>
              <div style={{ height: "100%", background: C.recall, borderRadius: "2px", width: `${(currentIndex / cards.length) * 100}%`, transition: "width 0.4s ease" }} />
            </div>

            <div style={{ background: C.surface, borderRadius: "14px", boxShadow: C.shadowLg, border: `1px solid ${C.border}`, overflow: "hidden" }}>
              <div style={{ padding: "14px 20px 0", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                  <TypeBadge type={card.source.type} />
                  <span style={{ fontSize: "12px", color: C.textMuted, fontFamily: "'Outfit', sans-serif" }}>{card.source.title}</span>
                  <HighlightTypePill typeId={card.highlightType} collection={card.collection} />
                </div>
                <BoxIndicator box={card.box} />
              </div>

              {needsContext.current && !contextPhase ? (
                <div style={{ padding: "20px 20px 24px" }}>
                  <div style={{ background: C.amberSoft, borderRadius: "10px", padding: "18px 20px", borderLeft: `3px solid ${C.amber}` }}>
                    <p style={{ fontSize: "13px", fontWeight: 600, color: C.amber, margin: "0 0 8px", fontFamily: "'Outfit', sans-serif" }}>First review — what's the key idea?</p>
                    <p style={{ fontFamily: "'Source Serif 4', serif", fontSize: "16px", lineHeight: 1.55, color: C.text, margin: "0 0 14px" }}>"{card.text}"</p>
                    <textarea placeholder="In your own words, what's the core concept here?" value={contextInput} onChange={e => setContextInput(e.target.value)}
                      rows={2} style={{ ...inputStyle, fontSize: "13.5px", lineHeight: 1.5, resize: "vertical" }} autoFocus />
                    <div style={{ display: "flex", gap: "8px", marginTop: "10px", justifyContent: "flex-end" }}>
                      <button onClick={handleContextSubmit} style={smallBtn(contextInput.trim() ? C.amber : C.textMuted, "#fff")}>
                        {contextInput.trim() ? "Save & quiz me" : "Skip — quiz me"}
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  <div style={{ padding: "20px 20px 24px" }}>
                    <div style={{ background: C.recallSoft, borderRadius: "10px", padding: "20px", borderLeft: `3px solid ${C.recall}` }}>
                      <p style={{ fontFamily: "'Source Serif 4', serif", fontSize: "18px", lineHeight: 1.55, color: C.text, margin: 0 }}>
                        {card.aiPrompt || "What concept does this highlight describe?"}
                      </p>
                    </div>
                    {(card.tags || []).length > 0 && (
                      <div style={{ display: "flex", gap: "4px", marginTop: "10px", flexWrap: "wrap" }}>
                        {card.tags.map(t => <TagPill key={t} tag={t} />)}
                      </div>
                    )}
                  </div>

                  {!revealed ? (
                    <div style={{ padding: "0 20px 24px", textAlign: "center" }}>
                      <p style={{ fontSize: "13px", color: C.textMuted, marginBottom: "14px", fontStyle: "italic" }}>Think of your answer, then reveal</p>
                      <button onClick={() => setRevealed(true)}
                        style={{ padding: "12px 40px", background: C.recall, color: "#fff", border: "none", borderRadius: "8px", fontSize: "15px", fontWeight: 500, cursor: "pointer", fontFamily: "'Outfit', sans-serif", boxShadow: `0 2px 8px ${C.recall}30` }}>
                        Reveal Answer
                      </button>
                      <p style={{ fontSize: "11px", color: C.textMuted, marginTop: "12px", opacity: 0.6 }}>or press Space</p>
                    </div>
                  ) : (
                    <div style={{ animation: "fadeIn 0.25s ease" }}>
                      <div style={{ padding: "0 20px", marginBottom: "16px" }}>
                        <div style={{ background: C.warmGray, borderRadius: "10px", padding: "16px 18px", borderLeft: `3px solid ${C.accent}40` }}>
                          <p style={{ fontFamily: "'Source Serif 4', serif", fontSize: "15.5px", lineHeight: 1.65, color: C.text, margin: 0 }}>"{card.text}"</p>
                          {(card.context || contextInput) && (
                            <p style={{ fontSize: "12.5px", color: C.textSoft, marginTop: "8px", fontStyle: "italic", paddingLeft: "12px", borderLeft: `2px solid ${C.borderSoft}` }}>{card.context || contextInput}</p>
                          )}
                        </div>
                        {card.box === 5 && card.masteredStreak >= 2 && (
                          <p style={{ fontSize: "11px", color: C.green, marginTop: "8px", fontWeight: 500 }}>🎓 One more "Got it" to master this!</p>
                        )}
                      </div>
                      <div style={{ padding: "14px 20px", borderTop: `1px solid ${C.borderSoft}`, display: "flex", gap: "10px", background: C.warmGray, borderRadius: "0 0 14px 14px" }}>
                        <button onClick={() => handleAssess(false)}
                          style={{ flex: 1, padding: "11px", border: `1.5px solid ${C.red}30`, borderRadius: "8px", background: C.redSoft, color: C.red, fontSize: "14px", fontWeight: 500, cursor: "pointer", fontFamily: "'Outfit', sans-serif" }}>
                          ← Didn't get it
                        </button>
                        <button onClick={() => handleAssess(true)}
                          style={{ flex: 1, padding: "11px", border: `1.5px solid ${C.green}30`, borderRadius: "8px", background: C.greenSoft, color: C.green, fontSize: "14px", fontWeight: 500, cursor: "pointer", fontFamily: "'Outfit', sans-serif" }}>
                          Got it →
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ==================== APP SHELL ====================
function NotedApp({ db, user, onSignOut }) {
  const data = db.data;
  const [mode, setMode] = useState("notes");
  const [selectedSource, setSelectedSource] = useState(null);
  const [selectedCollection, setSelectedCollection] = useState(null);
  const [selectedTag, setSelectedTag] = useState(null);
  const [toast, setToast] = useState(null);
  const [nudge, setNudge] = useState(null);

  const dueCount = getDueHighlights(data.collections).length;

  if (db.loading) return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100vh", background: C.bg, fontFamily: "'Outfit', sans-serif", color: C.textMuted }}>Loading your highlights...</div>
  );

  return (
    <>
      <div style={{ display: "flex", flexDirection: "column", height: "100vh", background: C.bg, fontFamily: "'Outfit', sans-serif", color: C.text }}>
        {/* Top Bar */}
        <div style={{ padding: "0 24px", height: "52px", borderBottom: `1px solid ${C.border}`, background: C.surface, display: "flex", alignItems: "center", justifyContent: "space-between", flexShrink: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
            <h1 style={{ fontFamily: "'Source Serif 4', serif", fontSize: "20px", fontWeight: 600, color: C.text }}>Noted</h1>
            <span style={{ fontSize: "11px", color: C.textMuted, letterSpacing: "0.3px", borderLeft: `1px solid ${C.border}`, paddingLeft: "14px" }}>Read · Capture · Retain</span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            <div style={{ display: "flex", background: C.warmGray, borderRadius: "8px", padding: "3px", border: `1px solid ${C.border}` }}>
              {[
                { id: "capture", icon: "⚡", label: "Capture" },
                { id: "notes", icon: "📝", label: "Notes" },
                { id: "recall", icon: "🧠", label: "Recall" },
              ].map(m => (
                <button key={m.id} onClick={() => setMode(m.id)}
                  style={{
                    padding: "6px 16px", borderRadius: "6px", border: "none", cursor: "pointer",
                    fontSize: "12.5px", fontWeight: 500, fontFamily: "'Outfit', sans-serif",
                    background: mode === m.id ? (m.id === "recall" ? C.recall : C.surface) : "transparent",
                    color: mode === m.id ? (m.id === "recall" ? "#fff" : C.text) : C.textMuted,
                    boxShadow: mode === m.id ? C.shadow : "none", transition: "all 0.2s", position: "relative",
                  }}>
                  {m.icon} {m.label}
                  {m.id === "recall" && dueCount > 0 && mode !== "recall" && (
                    <span style={{ position: "absolute", top: "-4px", right: "-4px", background: C.recall, color: "#fff", fontSize: "9px", fontWeight: 700, width: "16px", height: "16px", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", border: `2px solid ${C.warmGray}` }}>{dueCount > 9 ? "9+" : dueCount}</span>
                  )}
                </button>
              ))}
            </div>
            <button onClick={onSignOut} title="Sign out" style={{ width: "32px", height: "32px", borderRadius: "50%", border: `1px solid ${C.border}`, background: C.warmGray, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "13px", overflow: "hidden" }}>
              {user?.user_metadata?.avatar_url ? <img src={user.user_metadata.avatar_url} style={{ width: "100%", height: "100%", borderRadius: "50%" }} alt="" /> : "👤"}
            </button>
          </div>
        </div>

        {/* Nudge bar */}
        {nudge && mode === "capture" && (
          <div style={{ padding: "10px 24px", background: C.recallSoft, borderBottom: `1px solid ${C.recall}20`, display: "flex", alignItems: "center", justifyContent: "space-between", animation: "fadeIn 0.3s ease" }}>
            <p style={{ fontSize: "13px", color: C.recall, margin: 0 }}>🧠 You've added {nudge} highlights this session. Quick 2-min recall?</p>
            <div style={{ display: "flex", gap: "8px" }}>
              <button onClick={() => { setMode("recall"); setNudge(null); }} style={{ ...smallBtn(C.recall, "#fff"), padding: "5px 14px", fontSize: "12px" }}>Let's go</button>
              <button onClick={() => setNudge(null)} style={{ ...smallBtn("transparent", C.recall), padding: "5px 14px", fontSize: "12px" }}>Later</button>
            </div>
          </div>
        )}

        {/* Content */}
        <div style={{ flex: 1, display: "flex", overflow: "hidden" }}>
          {mode === "capture" ? (
            <QuickCapture data={data} db={db} onNudgeRecall={setNudge} setToast={setToast} />
          ) : mode === "notes" ? (
            <NotesView data={data} db={db}
              selectedSource={selectedSource} setSelectedSource={setSelectedSource}
              selectedCollection={selectedCollection} setSelectedCollection={setSelectedCollection}
              selectedTag={selectedTag} setSelectedTag={setSelectedTag} setToast={setToast} />
          ) : (
            <RecallView data={data} db={db} />
          )}
        </div>
      </div>

      {toast && <Toast message={toast} onDone={() => setToast(null)} />}
    </>
  );
}

const inputStyle = {
  width: "100%", padding: "10px 12px", border: `1px solid ${C.border}`,
  borderRadius: "8px", fontFamily: "'Outfit', sans-serif", fontSize: "14px",
  color: C.text, background: C.bg, lineHeight: 1.5,
};
const smallBtn = (bg, color) => ({
  padding: "7px 16px", background: bg, color, border: "none", borderRadius: "6px",
  fontSize: "13px", fontWeight: 500, cursor: "pointer", fontFamily: "'Outfit', sans-serif",
});
const pillStyle = (active) => ({
  padding: "5px 10px", borderRadius: "6px", border: `1px solid ${active ? C.recall : C.border}`,
  background: active ? C.recallSoft : C.surface, color: active ? C.recall : C.textSoft,
  fontSize: "12px", fontWeight: 500, cursor: "pointer", fontFamily: "'Outfit', sans-serif",
});


const globalStyles = `
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: 'Outfit', sans-serif; overflow: hidden; }
@keyframes fadeIn { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: translateY(0); } }
textarea:focus, input:focus { outline: none; box-shadow: 0 0 0 2px #E8622F20; border-color: #E8622F !important; }
select:focus { outline: none; }
::-webkit-scrollbar { width: 5px; }
::-webkit-scrollbar-thumb { background: #EBEBEB; border-radius: 3px; }
::selection { background: #FEF0EB; }
button:hover { opacity: 0.92; }
button { font-family: 'Outfit', sans-serif; }
`;

function App() {
  const { user, loading: authLoading, signInWithGoogle, signOut } = useAuth();
  const db = useDatabase(user?.id);

  if (authLoading) {
    return (
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100vh", background: "#FAFAF7", fontFamily: "'Outfit', sans-serif", color: "#9C9C9C" }}>
        <div style={{ textAlign: "center" }}>
          <div style={{ fontSize: "28px", marginBottom: "12px" }}>📝</div>
          <p>Loading...</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return <LoginPage onSignIn={signInWithGoogle} />;
  }

  return <NotedApp db={db} user={user} onSignOut={signOut} />;
}

const style = document.createElement('style');
style.textContent = globalStyles;
document.head.appendChild(style);

ReactDOM.createRoot(document.getElementById('root')).render(<App />);
