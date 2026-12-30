// The toolbar button opens the clips. The badge says whether the game is being recorded.
chrome.action.onClicked.addListener(() => chrome.tabs.create({ url: chrome.runtime.getURL('clips.html') }));

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!sender.tab || msg.badge === undefined) return;
  chrome.action.setBadgeText({ tabId: sender.tab.id, text: msg.badge });
  chrome.action.setBadgeBackgroundColor({ tabId: sender.tab.id, color: '#c0392b' });
});

// Alt+H: the whole game tab without Chrome's question. Needs the optional tabCapture permission, which the
// player switches on in the clips page. Chrome itself hands out a tab only after this key was pressed in it.
const GAME = 'https://game.playwholehog.com/';
async function hud(tab) {
  if (!tab?.url?.startsWith(GAME)) return; // the url is only visible for the game
  let id = null;
  if (chrome.tabCapture) id = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id, consumerTabId: tab.id }).catch((e) => { console.warn(e.message); return null; });
  chrome.tabs.sendMessage(tab.id, { hud: id }).catch(() => {});
}
chrome.commands.onCommand.addListener((name, tab) => { if (name === 'hud') hud(tab); });
