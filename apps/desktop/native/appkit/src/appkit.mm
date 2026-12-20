#import <AppKit/AppKit.h>
#import <CoreText/CoreText.h>

#include <node_api.h>

#include <exception>
#include <limits>
#include <memory>
#include <string>
#include <utility>
#include <vector>

// Electron sets NSMenu.autoenablesItems = NO and only refreshes items it owns
// (representedObject). AppKit injects Start Dictation with action startDictation:;
// that item is not in Electron's menu model, so enabled must be set here.

static bool SpiritSetMenuItemEnabledByAction(NSMenu *menu, SEL action, BOOL enabled) {
  if (menu == nil) {
    return false;
  }
  for (NSMenuItem *item in menu.itemArray) {
    if (item.action == action) {
      item.enabled = enabled;
      return true;
    }
    if (item.hasSubmenu && SpiritSetMenuItemEnabledByAction(item.submenu, action, enabled)) {
      return true;
    }
  }
  return false;
}

static bool SpiritSetStartDictationMenuEnabled(bool enabled) {
  SEL action = NSSelectorFromString(@"startDictation:");
  __block bool found = false;
  void (^apply)(void) = ^{
    found = SpiritSetMenuItemEnabledByAction(NSApp.mainMenu, action, enabled ? YES : NO);
  };
  if ([NSThread isMainThread]) {
    apply();
  } else {
    dispatch_sync(dispatch_get_main_queue(), apply);
  }
  return found;
}

static napi_value SpiritSetStartDictationMenuEnabledNapi(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1] = {nullptr};
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);

  bool enabled = false;
  if (argc >= 1) {
    napi_get_value_bool(env, args[0], &enabled);
  }

  napi_value result;
  napi_get_boolean(env, SpiritSetStartDictationMenuEnabled(enabled), &result);
  return result;
}

struct CFReleaseDeleter {
  void operator()(CFTypeRef ref) const noexcept {
    if (ref != nullptr) {
      CFRelease(ref);
    }
  }
};

using ScopedCFArrayRef = std::unique_ptr<const void, CFReleaseDeleter>;

static bool AppendCFStringUtf8(CFStringRef str, std::vector<std::string> &out) {
  const CFIndex utf16Length = CFStringGetLength(str);
  if (utf16Length <= 0) {
    return true;
  }

  const CFRange fullRange = CFRangeMake(0, utf16Length);
  CFIndex utf8Length = 0;
  const CFIndex converted = CFStringGetBytes(
      str, fullRange, kCFStringEncodingUTF8, 0, false, nullptr, 0, &utf8Length);
  if (converted != utf16Length || utf8Length <= 0) {
    return false;
  }

  std::string buffer(static_cast<size_t>(utf8Length), '\0');
  CFIndex written = 0;
  const CFIndex copied = CFStringGetBytes(
      str, fullRange, kCFStringEncodingUTF8, 0, false,
      reinterpret_cast<UInt8 *>(buffer.data()), utf8Length, &written);
  if (copied != utf16Length || written != utf8Length) {
    return false;
  }

  out.push_back(std::move(buffer));
  return true;
}

struct FontListAsyncWork {
  napi_async_work work = nullptr;
  napi_deferred deferred = nullptr;
  std::vector<std::string> families;
  std::string errorMessage;
  const char *staticErrorMessage = nullptr;
  bool failed = false;
};

static void RejectDeferredWithMessage(napi_env env, napi_deferred deferred, const char *message) {
  bool exceptionPending = false;
  if (napi_is_exception_pending(env, &exceptionPending) == napi_ok && exceptionPending) {
    napi_value exception = nullptr;
    if (napi_get_and_clear_last_exception(env, &exception) == napi_ok && exception != nullptr) {
      napi_reject_deferred(env, deferred, exception);
      return;
    }
  }
  napi_value msg = nullptr;
  napi_value err = nullptr;
  if (napi_create_string_utf8(env, message, NAPI_AUTO_LENGTH, &msg) == napi_ok &&
      napi_create_error(env, nullptr, msg, &err) == napi_ok) {
    napi_reject_deferred(env, deferred, err);
    return;
  }
  napi_value undefinedVal = nullptr;
  if (napi_get_undefined(env, &undefinedVal) == napi_ok) {
    napi_reject_deferred(env, deferred, undefinedVal);
  }
}

static void ExecuteListAvailableFontFamilies(napi_env /*env*/, void *data) {
  auto *state = static_cast<FontListAsyncWork *>(data);
  try {
    @autoreleasepool {
      // CTFontManagerCopyAvailableFontFamilyNames is thread-safe and does not require
      // AppKit main-thread initialization, so it can safely run on libuv's worker pool.
      ScopedCFArrayRef rawFamilies(CTFontManagerCopyAvailableFontFamilyNames());
      if (!rawFamilies) {
        state->failed = true;
        state->staticErrorMessage = "CTFontManagerCopyAvailableFontFamilyNames returned null";
        return;
      }

      auto arrayRef = static_cast<CFArrayRef>(rawFamilies.get());
      const CFIndex count = CFArrayGetCount(arrayRef);
      if (count > 0) {
        state->families.reserve(static_cast<size_t>(count));
      }

      const CFTypeID stringTypeId = CFStringGetTypeID();
      for (CFIndex i = 0; i < count; ++i) {
        const void *entry = CFArrayGetValueAtIndex(arrayRef, i);
        if (entry == nullptr || CFGetTypeID(entry) != stringTypeId) {
          continue;
        }
        AppendCFStringUtf8(static_cast<CFStringRef>(entry), state->families);
      }
    }
  } catch (const std::exception &err) {
    state->families.clear();
    state->failed = true;
    state->staticErrorMessage = "Native exception while enumerating macOS font families";
    try {
      state->errorMessage = err.what();
    } catch (...) {
      state->errorMessage.clear();
    }
  } catch (...) {
    state->families.clear();
    state->failed = true;
    state->staticErrorMessage = "Unexpected native error while enumerating macOS font families";
  }
}

static void CompleteListAvailableFontFamilies(napi_env env, napi_status status, void *data) {
  std::unique_ptr<FontListAsyncWork> state(static_cast<FontListAsyncWork *>(data));
  if (state->work != nullptr) {
    napi_delete_async_work(env, state->work);
    state->work = nullptr;
  }

  if (status == napi_cancelled) {
    return;
  }

  if (status != napi_ok) {
    RejectDeferredWithMessage(env, state->deferred,
                              "Failed to execute macOS font enumeration async work");
    return;
  }

  if (state->failed) {
    const char *msg = !state->errorMessage.empty()
                          ? state->errorMessage.c_str()
                          : (state->staticErrorMessage != nullptr
                                 ? state->staticErrorMessage
                                 : "Failed to enumerate macOS font families");
    RejectDeferredWithMessage(env, state->deferred, msg);
    return;
  }

  if (state->families.size() > std::numeric_limits<uint32_t>::max()) {
    RejectDeferredWithMessage(env, state->deferred, "Font family list exceeds maximum array size");
    return;
  }

  napi_value result = nullptr;
  if (napi_create_array_with_length(env, state->families.size(), &result) != napi_ok) {
    RejectDeferredWithMessage(env, state->deferred, "Failed to allocate font families result array");
    return;
  }

  for (size_t i = 0; i < state->families.size(); ++i) {
    const std::string &family = state->families[i];
    napi_value jsName = nullptr;
    if (napi_create_string_utf8(env, family.data(), family.size(), &jsName) != napi_ok ||
        napi_set_element(env, result, static_cast<uint32_t>(i), jsName) != napi_ok) {
      RejectDeferredWithMessage(env, state->deferred,
                                "Failed to populate font families result array");
      return;
    }
  }

  napi_resolve_deferred(env, state->deferred, result);
}

static napi_value SpiritListAvailableFontFamiliesNapi(napi_env env, napi_callback_info /*info*/) {
  try {
    auto state = std::make_unique<FontListAsyncWork>();
    napi_value promise = nullptr;
    if (napi_create_promise(env, &state->deferred, &promise) != napi_ok) {
      return nullptr;
    }

    napi_value resourceName = nullptr;
    if (napi_create_string_utf8(env, "spirit_list_available_font_families", NAPI_AUTO_LENGTH,
                                &resourceName) != napi_ok) {
      RejectDeferredWithMessage(env, state->deferred, "Failed to create async work resource name");
      return promise;
    }

    if (napi_create_async_work(env, nullptr, resourceName, ExecuteListAvailableFontFamilies,
                               CompleteListAvailableFontFamilies, state.get(),
                               &state->work) != napi_ok) {
      RejectDeferredWithMessage(env, state->deferred,
                                "Failed to create macOS font enumeration async work");
      return promise;
    }

    if (napi_queue_async_work(env, state->work) != napi_ok) {
      napi_delete_async_work(env, state->work);
      state->work = nullptr;
      RejectDeferredWithMessage(env, state->deferred,
                                "Failed to queue macOS font enumeration async work");
      return promise;
    }

    state.release();
    return promise;
  } catch (const std::exception &err) {
    napi_throw_error(env, nullptr, err.what());
    return nullptr;
  } catch (...) {
    napi_throw_error(env, nullptr,
                     "Unexpected native error while starting macOS font enumeration");
    return nullptr;
  }
}

NAPI_MODULE_INIT() {
  napi_value setDictationFn = nullptr;
  if (napi_create_function(env, "setStartDictationMenuEnabled", NAPI_AUTO_LENGTH,
                           SpiritSetStartDictationMenuEnabledNapi, nullptr,
                           &setDictationFn) != napi_ok ||
      napi_set_named_property(env, exports, "setStartDictationMenuEnabled",
                              setDictationFn) != napi_ok) {
    return nullptr;
  }

  napi_value listFontsFn = nullptr;
  if (napi_create_function(env, "listAvailableFontFamilies", NAPI_AUTO_LENGTH,
                           SpiritListAvailableFontFamiliesNapi, nullptr,
                           &listFontsFn) != napi_ok ||
      napi_set_named_property(env, exports, "listAvailableFontFamilies",
                              listFontsFn) != napi_ok) {
    return nullptr;
  }

  return exports;
}
