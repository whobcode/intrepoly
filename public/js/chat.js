// Simple in-session chat UI for humans and AI
import { sendChat } from './api.js';

let listEl, inputEl, formEl, badgeEl;

function ensureElements() {
  listEl = document.getElementById('chat-list');
  inputEl = document.getElementById('chat-input');
  formEl = document.getElementById('chat-form');
  badgeEl = document.getElementById('chat-badge');
}

// Toggle chat panel visibility
export function toggleChatPanel() {
  const panel = document.getElementById('chat');
  if (!panel) return;
  const collapsed = panel.getAttribute('data-collapsed') === '1';
  panel.setAttribute('data-collapsed', collapsed ? '0' : '1');
  if (!collapsed && badgeEl) {
    badgeEl.textContent = '0';
    badgeEl.style.display = 'none';
  }
  // Focus input when opening
  if (collapsed && inputEl) {
    setTimeout(() => inputEl.focus(), 100);
  }
}

// Ask AI using the selected model from the dropdown
async function askAI(prompt) {
  const modelSelect = document.getElementById('aiModelSelect');
  const selectedModel = modelSelect?.value || undefined;

  // Show thinking message
  appendChatMessage({ name: 'AI', text: '🤔 Thinking...', ts: Date.now() });

  try {
    const response = await fetch('/api/strategy/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: selectedModel,
        prompt: prompt,
        gameState: window.__state?.lastGameState
      })
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || `HTTP ${response.status}`);
    }

    if (data.success && data.response) {
      // Remove "Thinking..." and show actual response
      const items = listEl.querySelectorAll('.chat-item');
      const lastItem = items[items.length - 1];
      if (lastItem && lastItem.textContent.includes('Thinking...')) {
        lastItem.remove();
      }
      appendChatMessage({ name: 'AI', text: data.response, ts: Date.now() });
    } else {
      throw new Error(data.error || 'No response');
    }
  } catch (error) {
    // Remove "Thinking..." and show error
    const items = listEl.querySelectorAll('.chat-item');
    const lastItem = items[items.length - 1];
    if (lastItem && lastItem.textContent.includes('Thinking...')) {
      lastItem.remove();
    }
    appendChatMessage({ name: 'AI', text: `❌ Error: ${error.message}`, ts: Date.now() });
  }
}

export function initChatUI() {
  ensureElements();
  if (!formEl || !inputEl || !listEl) return;
  formEl.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = inputEl.value.trim();
    if (!v) return;

    // Check for @ai prefix
    if (v.toLowerCase().startsWith('@ai ') || v.toLowerCase() === '@ai') {
      const prompt = v.substring(3).trim() || 'What should I do next?';
      // Show user's message first
      appendChatMessage({ name: window.__user || 'You', text: v, ts: Date.now() });
      inputEl.value = '';
      askAI(prompt);
    } else {
      sendChat(v);
      inputEl.value = '';
    }
  });
}

export function appendChatMessage(msg) {
  ensureElements();
  if (!listEl) return;
  const name = (msg?.name || 'Player').toString();
  const text = (msg?.text || '').toString();
  const time = new Date(msg?.ts || Date.now());
  const hh = String(time.getHours()).padStart(2, '0');
  const mm = String(time.getMinutes()).padStart(2, '0');
  const item = document.createElement('div');
  item.className = 'chat-item';
  item.innerHTML = `<span class="chat-time">[${hh}:${mm}]</span> <span class="chat-name">${escapeHtml(name)}</span>: <span class="chat-text">${escapeHtml(text)}</span>`;
  listEl.appendChild(item);
  listEl.scrollTop = listEl.scrollHeight;
  // Increment unread badge if chat panel collapsed
  const panel = document.getElementById('chat');
  if (panel && panel.getAttribute('data-collapsed') === '1' && badgeEl) {
    const n = parseInt(badgeEl.textContent || '0', 10) || 0;
    badgeEl.textContent = String(n + 1);
    badgeEl.style.display = '';
  }
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Toggle behavior for the floating panel
window.addEventListener('DOMContentLoaded', () => {
  const tab = document.getElementById('chat-tab');
  const panel = document.getElementById('chat');
  if (!tab || !panel) return;
  tab.addEventListener('click', () => {
    toggleChatPanel();
  });

  // The chat is docked in the sidebar now; forget any old floating position.
  localStorage.removeItem('chat-panel-state');

  // Keyboard shortcut: Ctrl+Shift+T to toggle chat
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 't') {
      e.preventDefault();
      toggleChatPanel();
    }
  });
});
