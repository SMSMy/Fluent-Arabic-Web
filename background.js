/**
 * background.js — Service Worker
 *
 * المسؤوليات:
 * 1. إدارة الإعدادات (chrome.storage.sync)
 * 2. بث الإعدادات لكل التبويبات عند التغيير
 * 3. اختصارات لوحة المفاتيح
 * 4. تنظيف البيانات القديمة
 * 5. تحديث شارة الأيقونة
 */

// === الإعدادات الافتراضية ===
const DEFAULT_SETTINGS = {
  enabled: true,
  autoDetect: true,
  detectionThreshold: 0.15,
  font: 'thmanyah',
  customFonts: [],
  whitelist: [],
  blacklist: [],
  perSite: {}
};

// كاش حالة RTL لكل تبويب (tabId → boolean) مع دعم chrome.storage.session
var tabRTLStatus = {};
var SESSION_STATUS_KEY = 'fluentRTLTabStatus';

function syncTabStatusToSession() {
  try {
    if (chrome.storage && chrome.storage.session && typeof chrome.storage.session.set === 'function') {
      chrome.storage.session.set({ [SESSION_STATUS_KEY]: tabRTLStatus }, function () {
        if (chrome.runtime.lastError) { /* ignore */ }
      });
    }
  } catch (e) { /* ignore */ }
}

function loadTabStatusFromSession(tabId, callback) {
  try {
    if (chrome.storage && chrome.storage.session && typeof chrome.storage.session.get === 'function') {
      chrome.storage.session.get(SESSION_STATUS_KEY, function (res) {
        if (chrome.runtime.lastError) { callback(undefined); return; }
        var map = (res && res[SESSION_STATUS_KEY]) || {};
        callback(map[tabId]);
      });
      return;
    }
  } catch (e) { /* ignore */ }
  callback(undefined);
}

function prunePerSite(perSiteObj) {
  if (!perSiteObj || typeof perSiteObj !== 'object' || Array.isArray(perSiteObj)) return {};
  var clean = {};
  var keys = Object.keys(perSiteObj);
  for (var i = 0; i < keys.length; i++) {
    var cfg = perSiteObj[keys[i]];
    if (!cfg || typeof cfg !== 'object') continue;
    var hasSel = Array.isArray(cfg.selectors) && cfg.selectors.length > 0;
    if (hasSel || typeof cfg.enabled === 'boolean') {
      clean[keys[i]] = cfg;
    }
  }
  return clean;
}

// #24: تتبع بسيط للأخطاء في الـ service worker
var _errorLog = [];
var MAX_ERROR_LOG = 50;

function logError(context, message) {
  _errorLog.push({
    context: context,
    message: String(message).substring(0, 200),
    time: new Date().toISOString()
  });
  if (_errorLog.length > MAX_ERROR_LOG) _errorLog.shift();
  console.warn('[FluentRTL] Error in ' + context + ':', message);
}

// =========================================================================
// 1. إدارة الإعدادات
// =========================================================================

/**
 * تحميل الإعدادات مع دمج perSite من chrome.storage.local (مع ترحيل آمن من sync)
 * @returns {Promise<Object>}
 */
function loadSettings() {
  return new Promise(function (resolve) {
    chrome.storage.sync.get('fluentRTLSettings', function (result) {
      if (chrome.runtime.lastError) {
        logError('loadSettings:sync', chrome.runtime.lastError.message);
      }
      const settings = Object.assign({}, DEFAULT_SETTINGS, (result && result.fluentRTLSettings) || {});
      const legacyPerSite = prunePerSite(settings.perSite);

      if (chrome.storage.local && typeof chrome.storage.local.get === 'function') {
        chrome.storage.local.get('fluentRTLPerSite', function (localRes) {
          if (chrome.runtime.lastError) {
            logError('loadSettings:local', chrome.runtime.lastError.message);
          }
          const localPerSite = prunePerSite(localRes && localRes.fluentRTLPerSite);
          if (Object.keys(localPerSite).length > 0) {
            settings.perSite = localPerSite;
          } else if (Object.keys(legacyPerSite).length > 0) {
            settings.perSite = legacyPerSite;
            chrome.storage.local.set({ fluentRTLPerSite: legacyPerSite }, function () {
              if (chrome.runtime.lastError) {
                logError('migratePerSite', chrome.runtime.lastError.message);
              }
            });
          } else {
            settings.perSite = {};
          }
          resolve(settings);
        });
      } else {
        settings.perSite = legacyPerSite;
        resolve(settings);
      }
    });
  });
}

/**
 * حفظ الإعدادات — perSite إلى local (بلا حد 8KB) وبقية الإعدادات الخفيفة إلى sync
 * @param {Object} newSettings
 * @returns {Promise<{success: boolean, error?: string}>}
 */
function saveSettings(newSettings) {
  return new Promise(function (resolve) {
    const merged = Object.assign({}, DEFAULT_SETTINGS, newSettings || {});
    const cleanPerSite = prunePerSite(merged.perSite);
    const syncPayload = {
      enabled: merged.enabled,
      autoDetect: merged.autoDetect,
      detectionThreshold: merged.detectionThreshold,
      font: merged.font,
      customFonts: merged.customFonts || [],
      whitelist: merged.whitelist || [],
      blacklist: merged.blacklist || [],
      perSite: {}
    };

    const saveSync = function () {
      chrome.storage.sync.set({ fluentRTLSettings: syncPayload }, function () {
        if (chrome.runtime.lastError) {
          logError('saveSettings:sync', chrome.runtime.lastError.message);
          resolve({ success: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve({ success: true });
      });
    };

    if (chrome.storage.local && typeof chrome.storage.local.set === 'function') {
      chrome.storage.local.set({ fluentRTLPerSite: cleanPerSite }, function () {
        if (chrome.runtime.lastError) {
          logError('saveSettings:local', chrome.runtime.lastError.message);
          resolve({ success: false, error: chrome.runtime.lastError.message });
          return;
        }
        saveSync();
      });
    } else {
      syncPayload.perSite = cleanPerSite;
      saveSync();
    }
  });
}

/**
 * بث الإعدادات لكل التبويبات
 * @param {Object} settings
 */
function broadcastSettings(settings) {
  chrome.tabs.query({}, function (tabs) {
    for (const tab of tabs) {
      try {
        chrome.tabs.sendMessage(tab.id, {
          type: 'fluent-rtl-settings-updated',
          settings: settings  // نُرسل الإعدادات مع الرسالة لتجنب قراءة إضافية من storage
        }, function () {
          if (chrome.runtime.lastError) { /* تجاهل — التبويب قد لا يحتوي على content script */ }
        });
      } catch (e) {
        // تجاهل
      }
    }
  });
}

// =========================================================================
// 2. اختصارات لوحة المفاتيح
// =========================================================================

chrome.commands.onCommand.addListener(function (command) {
  if (command === 'toggle') {
    chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
      if (tabs.length > 0) {
        chrome.tabs.sendMessage(tabs[0].id, {
          type: 'fluent-rtl-toggle'
        }, function (response) {
          if (chrome.runtime.lastError) { return; }
          if (response) {
            updateBadge(tabs[0].id, response.active);
          }
        });
      }
    });
  }
});

// =========================================================================
// 3. تحديث شارة الأيقونة
// =========================================================================

function updateBadge(tabId, active) {
  // تحديث الكاش المحلي + الجلسة
  if (tabId) {
    tabRTLStatus[tabId] = !!active;
    syncTabStatusToSession();
  }

  try {
    if (active) {
      chrome.action.setBadgeText({ text: 'RTL', tabId: tabId }, function () {
        if (chrome.runtime.lastError) { /* ignore */ }
      });
      chrome.action.setBadgeBackgroundColor({ color: '#4CAF50', tabId: tabId }, function () {
        if (chrome.runtime.lastError) { /* ignore */ }
      });
      chrome.action.setBadgeTextColor({ color: '#FFFFFF', tabId: tabId }, function () {
        if (chrome.runtime.lastError) { /* ignore */ }
      });
    } else {
      chrome.action.setBadgeText({ text: '', tabId: tabId }, function () {
        if (chrome.runtime.lastError) { /* ignore */ }
      });
    }
  } catch (e) {
    // ignore
  }
}

// =========================================================================
// 4. استقبال الرسائل من content scripts و popup
// =========================================================================

chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  switch (message.type) {
    case 'fluent-rtl-status':
      // تحديث الشارة بناءً على حالة التبويب
      if (sender.tab) {
        updateBadge(sender.tab.id, message.active);
      }
      sendResponse({ received: true });
      return false;

    case 'fluent-rtl-get-settings':
      loadSettings().then(function (settings) {
        sendResponse(settings);
      });
      return true; // async

    case 'fluent-rtl-save-settings':
      saveSettings(message.settings).then(function (saveResult) {
        if (saveResult && saveResult.success === false) {
          sendResponse({ success: false, error: saveResult.error });
          return;
        }
        broadcastSettings(message.settings);
        sendResponse({ success: true });
      });
      return true; // async

    case 'fluent-rtl-toggle-tab':
      chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        if (tabs.length > 0) {
          chrome.tabs.sendMessage(tabs[0].id, {
            type: 'fluent-rtl-toggle'
          }, function (response) {
            if (chrome.runtime.lastError) {
              sendResponse({ active: false });
              return;
            }
            if (response) {
              updateBadge(tabs[0].id, response.active);
              sendResponse(response);
            } else {
              sendResponse({ active: false });
            }
          });
        } else {
          sendResponse({ active: false });
        }
      });
      return true; // async

    case 'fluent-rtl-get-tab-status':
      chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        if (tabs.length > 0) {
          chrome.tabs.sendMessage(tabs[0].id, {
            type: 'fluent-rtl-get-status'
          }, function (response) {
            if (chrome.runtime.lastError) {
              sendResponse({ active: false, arabicRatio: 0 });
              return;
            }
            sendResponse(response || { active: false, arabicRatio: 0 });
          });
        } else {
          sendResponse({ active: false, arabicRatio: 0 });
        }
      });
      return true; // async

    case 'fluent-rtl-update-font':
      chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        if (tabs.length > 0) {
          chrome.tabs.sendMessage(tabs[0].id, {
            type: 'fluent-rtl-update-font',
            font: message.font
          }, function (response) {
            if (chrome.runtime.lastError) {
              sendResponse({ applied: false });
              return;
            }
            sendResponse(response || { applied: false });
          });
        } else {
          sendResponse({ applied: false });
        }
      });
      return true; // async

    // #31/#32/#44: إعادة توجيه رسائل منتقي العناصر وطبيب الموقع وإعادة التطبيق إلى التبويب النشط
    case 'fluent-rtl-start-picker':
    case 'fluent-rtl-stop-picker':
    case 'fluent-rtl-doctor':
    case 'fluent-rtl-reapply':
      chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        if (tabs.length === 0) {
          sendResponse({ error: 'no-tab' });
          return;
        }
        var tabUrl = tabs[0].url || '';
        var isChromePage = tabUrl.indexOf('chrome://') === 0 ||
          tabUrl.indexOf('edge://') === 0 ||
          tabUrl.indexOf('chrome-extension://') === 0 ||
          tabUrl.indexOf('chrome-search://') === 0;
        if (isChromePage) {
          sendResponse({ error: 'chrome-page', detail: tabUrl });
          return;
        }

        chrome.tabs.sendMessage(tabs[0].id, { type: message.type }, function (response) {
          if (chrome.runtime.lastError) {
            // #44: التبويب قديم — أعد تحميله بعد تحديث الإضافة (content script ميت)
            var msg = chrome.runtime.lastError.message || '';
            sendResponse({ error: 'no-receiver', detail: msg });
            return;
          }
          sendResponse(response || {});
        });
      });
      return true; // async

    default:
      return false;
  }
});

// =========================================================================
// 5. تحديث الشارة عند تبديل التبويبات
// =========================================================================

// #14: تطبيق فعلي لـ onActivated — يقرأ الكاش أو chrome.storage.session ثم يستعلم من content script
chrome.tabs.onActivated.addListener(function (activeInfo) {
  var tabId = activeInfo.tabId;

  var queryContentScript = function () {
    chrome.tabs.sendMessage(tabId, { type: 'fluent-rtl-get-status' }, function (response) {
      if (chrome.runtime.lastError) {
        try {
          chrome.action.setBadgeText({ text: '', tabId: tabId }, function () {
            if (chrome.runtime.lastError) { /* ignore */ }
          });
        } catch (e) { /* ignore */ }
        return;
      }
      if (response) {
        updateBadge(tabId, response.active);
      }
    });
  };

  if (typeof tabRTLStatus[tabId] !== 'undefined') {
    updateBadge(tabId, tabRTLStatus[tabId]);
    return;
  }

  loadTabStatusFromSession(tabId, function (sessionActive) {
    if (typeof sessionActive === 'boolean') {
      tabRTLStatus[tabId] = sessionActive;
      updateBadge(tabId, sessionActive);
    } else {
      queryContentScript();
    }
  });
});

// تنظيف كاش التبويبات المغلقة
chrome.tabs.onRemoved.addListener(function (tabId) {
  delete tabRTLStatus[tabId];
  syncTabStatusToSession();
});

// =========================================================================
// 6. تنظيف البيانات القديمة عند التثبيت
// =========================================================================

chrome.runtime.onInstalled.addListener(function (details) {
  if (details.reason === 'install') {
    // تثبيت جديد — حفظ الإعدادات الافتراضية
    saveSettings(DEFAULT_SETTINGS);
  } else if (details.reason === 'update') {
    // تحديث — دمج الإعدادات القديمة مع الجديدة
    loadSettings().then(function (settings) {
      const merged = Object.assign({}, DEFAULT_SETTINGS, settings);
      saveSettings(merged);
    });
  }
});

// =========================================================================
// 7. تهيئة Service Worker
// =========================================================================

console.log('[FluentRTL] Background service worker initialized');
