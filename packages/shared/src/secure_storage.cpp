#include "openaxe/secure_storage.h"

// Debug builds (any platform, including a locally-built macOS/Windows dev
// binary) deliberately skip the real OS keychain/credential manager below
// and fall through to the plain-file backend instead - see secure_storage.h
// for why. An ad-hoc/dev code signature changes on every rebuild, and both
// Keychain Services and Credential Manager tie access grants to that
// signature, so a Debug developer would otherwise hit a fresh "allow access"
// prompt after every single rebuild. Release builds (the only ones that
// ever ship) are unaffected - their signature is stable, so this trade only
// ever applies during local development.
#if !defined(NDEBUG) || (!defined(__APPLE__) && !defined(_WIN32))
#define OPENAXE_SECURE_STORAGE_USE_PLAIN_FILE 1
#endif

#if defined(OPENAXE_SECURE_STORAGE_USE_PLAIN_FILE)
#include <cstdlib>
#include <filesystem>
#include <fstream>
#ifndef _WIN32
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#endif
#elif defined(__APPLE__)
#include <CoreFoundation/CoreFoundation.h>
#include <Security/Security.h>
#elif defined(_WIN32)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>

#include <wincred.h>
#endif

namespace openaxe::secure_storage {

namespace {
// Migrated in #311 / #326: `NAM Web Studio` -> `OpenAxe` with copy-then-delete.
// Old service is tried as fallback and migrated on first successful read/write.
constexpr const char* kServiceName = "OpenAxe";
constexpr const char* kOldServiceName = "NAM Web Studio";
}  // namespace

#if defined(OPENAXE_SECURE_STORAGE_USE_PLAIN_FILE)

namespace {
// NOTE: this is a plain file, not a real OS keychain/credential manager -
// see the header and the NDEBUG note above for why Debug builds land here
// on every platform. On POSIX it's chmod'd to owner-only; on Windows it
// relies on %LOCALAPPDATA%'s own per-user ACL (no chmod equivalent). Either
// way it's readable by any other process running as the same OS user, which
// a real keychain would not allow - fine for a developer's own refresh
// token during local iteration, not something to ship.
std::filesystem::path BaseDataDir() {
#if defined(_WIN32)
  const char* local_app_data = std::getenv("LOCALAPPDATA");
  const std::filesystem::path base =
      local_app_data && *local_app_data ? std::filesystem::path(local_app_data) : ".";
#else
  const char* xdg = std::getenv("XDG_DATA_HOME");
  const char* home = std::getenv("HOME");
  const std::filesystem::path base = xdg && *xdg
                                          ? std::filesystem::path(xdg)
                                          : std::filesystem::path(home ? home : ".") / ".local" /
                                                "share";
#endif
  return base;
}
std::filesystem::path SecretsDir() { return BaseDataDir() / "openaxe" / "secrets"; }
std::filesystem::path OldSecretsDir() { return BaseDataDir() / "nam-web-studio" / "secrets"; }

std::filesystem::path PathFor(const std::string& key) { return SecretsDir() / key; }
std::filesystem::path OldPathFor(const std::string& key) { return OldSecretsDir() / key; }

bool IsSafeKey(const std::string& key) {
  if (key.empty() || key.size() > 128) return false;
  for (unsigned char c : key) {
    const bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
                    (c >= '0' && c <= '9') || c == '_' || c == '-';
    if (!ok) return false;
  }
  return true;
}

bool WriteSecretFileAtomic(const std::filesystem::path& path, const std::string& value,
                           std::string* error) {
  std::error_code ec;
  const auto dir = path.parent_path();
  std::filesystem::create_directories(dir, ec);
#ifndef _WIN32
  ::chmod(dir.c_str(), S_IRWXU);
  // Create a unique temporary file with 0600 permissions and O_NOFOLLOW so the
  // secret is never world-readable (no chmod TOCTOU) and symlinks are refused.
  const std::string tmp = path.string() + ".tmp." + std::to_string(::getpid());
  ::unlink(tmp.c_str());
  const int fd = ::open(tmp.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, S_IRUSR | S_IWUSR);
  if (fd < 0) {
    if (error) *error = "failed to open " + tmp;
    return false;
  }
  size_t written = 0;
  while (written < value.size()) {
    const ssize_t n = ::write(fd, value.data() + written, value.size() - written);
    if (n <= 0) {
      ::close(fd);
      ::unlink(tmp.c_str());
      if (error) *error = "failed while writing " + tmp;
      return false;
    }
    written += static_cast<size_t>(n);
  }
  if (::close(fd) != 0) {
    ::unlink(tmp.c_str());
    if (error) *error = "failed while closing " + tmp;
    return false;
  }
  if (::rename(tmp.c_str(), path.c_str()) != 0) {
    ::unlink(tmp.c_str());
    if (error) *error = "failed to rename " + tmp;
    return false;
  }
  return true;
#else
  std::ofstream ofs(path, std::ios::binary | std::ios::trunc);
  if (!ofs) {
    if (error) *error = "failed to open " + path.string();
    return false;
  }
  ofs << value;
  ofs.close();
  if (!ofs) {
    if (error) *error = "failed while writing " + path.string();
    return false;
  }
  return true;
#endif
}
}  // namespace

bool Store(const std::string& key, const std::string& value, std::string* error) {
  if (!IsSafeKey(key)) {
    if (error) *error = "invalid secret key";
    return false;
  }
  if (!WriteSecretFileAtomic(PathFor(key), value, error)) return false;
  // Copy-then-delete: remove old file only after verified new write.
  std::error_code ec;
  std::filesystem::remove(OldPathFor(key), ec);
  return true;
}

std::optional<std::string> Load(const std::string& key, std::string* /*error*/) {
  if (!IsSafeKey(key)) return std::nullopt;
  // Try new location first
  {
    std::ifstream ifs(PathFor(key), std::ios::binary);
    if (ifs) {
      return std::string(std::istreambuf_iterator<char>(ifs), std::istreambuf_iterator<char>());
    }
  }
  // Fallback to old location, migrate on success
  {
    std::ifstream ifs(OldPathFor(key), std::ios::binary);
    if (!ifs) return std::nullopt;
    std::string value((std::istreambuf_iterator<char>(ifs)), std::istreambuf_iterator<char>());
    // Migrate: write to new atomically with 0600, delete old only after verified write
    if (WriteSecretFileAtomic(PathFor(key), value, nullptr)) {
      std::error_code ec;
      std::filesystem::remove(OldPathFor(key), ec);
    }
    return value;
  }
}

bool Delete(const std::string& key, std::string* /*error*/) {
  if (!IsSafeKey(key)) return false;
  std::error_code ec;
  std::filesystem::remove(PathFor(key), ec);
  std::filesystem::remove(OldPathFor(key), ec);
  return true;
}

#elif defined(__APPLE__)

namespace {
CFStringRef CFStringFromStd(const std::string& s) {
  return CFStringCreateWithBytes(kCFAllocatorDefault, reinterpret_cast<const UInt8*>(s.data()),
                                  static_cast<CFIndex>(s.size()), kCFStringEncodingUTF8, false);
}
}  // namespace

bool Store(const std::string& key, const std::string& value, std::string* error) {
  CFStringRef service = CFStringFromStd(kServiceName);
  CFStringRef account = CFStringFromStd(key);
  CFDataRef data = CFDataCreate(kCFAllocatorDefault, reinterpret_cast<const UInt8*>(value.data()),
                                static_cast<CFIndex>(value.size()));

  // Delete-then-add rather than SecItemUpdate: this runs once per token
  // refresh at most, not a hot path, and it's simpler to reason about than
  // update-or-add branching.
  {
    const void* keys[] = {kSecClass, kSecAttrService, kSecAttrAccount};
    const void* values[] = {kSecClassGenericPassword, service, account};
    CFDictionaryRef query = CFDictionaryCreate(kCFAllocatorDefault, keys, values, 3,
                                                &kCFTypeDictionaryKeyCallBacks,
                                                &kCFTypeDictionaryValueCallBacks);
    SecItemDelete(query);
    CFRelease(query);
  }

  const void* add_keys[] = {kSecClass, kSecAttrService, kSecAttrAccount, kSecValueData,
                            kSecAttrAccessible};
  const void* add_values[] = {kSecClassGenericPassword, service, account, data,
                              kSecAttrAccessibleAfterFirstUnlock};
  CFDictionaryRef add_query = CFDictionaryCreate(kCFAllocatorDefault, add_keys, add_values, 5,
                                                 &kCFTypeDictionaryKeyCallBacks,
                                                 &kCFTypeDictionaryValueCallBacks);
  const OSStatus status = SecItemAdd(add_query, nullptr);

  CFRelease(service);
  CFRelease(account);
  CFRelease(data);
  CFRelease(add_query);

  if (status != errSecSuccess) {
    if (error) *error = "SecItemAdd failed (" + std::to_string(status) + ")";
    return false;
  }
  // Copy-then-delete: remove old service entry only after verified new write.
  {
    CFStringRef oldService = CFStringFromStd(kOldServiceName);
    CFStringRef oldAccount = CFStringFromStd(key);
    const void* keys[] = {kSecClass, kSecAttrService, kSecAttrAccount};
    const void* values[] = {kSecClassGenericPassword, oldService, oldAccount};
    CFDictionaryRef query = CFDictionaryCreate(kCFAllocatorDefault, keys, values, 3,
                                                &kCFTypeDictionaryKeyCallBacks,
                                                &kCFTypeDictionaryValueCallBacks);
    SecItemDelete(query);
    CFRelease(oldService);
    CFRelease(oldAccount);
    CFRelease(query);
  }
  return true;
}

std::optional<std::string> Load(const std::string& key, std::string* error) {
  // Try new service first
  {
    CFStringRef service = CFStringFromStd(kServiceName);
    CFStringRef account = CFStringFromStd(key);
    const void* keys[] = {kSecClass, kSecAttrService, kSecAttrAccount, kSecReturnData,
                          kSecMatchLimit};
    const void* values[] = {kSecClassGenericPassword, service, account, kCFBooleanTrue,
                            kSecMatchLimitOne};
    CFDictionaryRef query = CFDictionaryCreate(kCFAllocatorDefault, keys, values, 5,
                                                &kCFTypeDictionaryKeyCallBacks,
                                                &kCFTypeDictionaryValueCallBacks);
    CFTypeRef result = nullptr;
    const OSStatus status = SecItemCopyMatching(query, &result);
    CFRelease(service);
    CFRelease(account);
    CFRelease(query);
    if (status == errSecSuccess && result) {
      CFDataRef data = static_cast<CFDataRef>(result);
      std::string value(reinterpret_cast<const char*>(CFDataGetBytePtr(data)),
                        static_cast<size_t>(CFDataGetLength(data)));
      CFRelease(result);
      return value;
    }
    if (result) CFRelease(result);
    if (status != errSecItemNotFound && status != errSecSuccess) {
      if (error) *error = "SecItemCopyMatching failed (" + std::to_string(status) + ")";
      return std::nullopt;
    }
  }
  // Fallback to old service, migrate on success
  {
    CFStringRef service = CFStringFromStd(kOldServiceName);
    CFStringRef account = CFStringFromStd(key);
    const void* keys[] = {kSecClass, kSecAttrService, kSecAttrAccount, kSecReturnData,
                          kSecMatchLimit};
    const void* values[] = {kSecClassGenericPassword, service, account, kCFBooleanTrue,
                            kSecMatchLimitOne};
    CFDictionaryRef query = CFDictionaryCreate(kCFAllocatorDefault, keys, values, 5,
                                                &kCFTypeDictionaryKeyCallBacks,
                                                &kCFTypeDictionaryValueCallBacks);
    CFTypeRef result = nullptr;
    const OSStatus status = SecItemCopyMatching(query, &result);
    CFRelease(service);
    CFRelease(account);
    CFRelease(query);
    if (status == errSecItemNotFound) return std::nullopt;
    if (status != errSecSuccess || !result) {
      if (error) *error = "SecItemCopyMatching failed (" + std::to_string(status) + ")";
      return std::nullopt;
    }
    CFDataRef data = static_cast<CFDataRef>(result);
    std::string value(reinterpret_cast<const char*>(CFDataGetBytePtr(data)),
                      static_cast<size_t>(CFDataGetLength(data)));
    CFRelease(result);
    // Migrate: write to new, delete old only after verified write
    std::string migrateError;
    if (Store(key, value, &migrateError)) {
      CFStringRef oldService = CFStringFromStd(kOldServiceName);
      CFStringRef oldAccount = CFStringFromStd(key);
      const void* delKeys[] = {kSecClass, kSecAttrService, kSecAttrAccount};
      const void* delValues[] = {kSecClassGenericPassword, oldService, oldAccount};
      CFDictionaryRef delQuery = CFDictionaryCreate(kCFAllocatorDefault, delKeys, delValues, 3,
                                                     &kCFTypeDictionaryKeyCallBacks,
                                                     &kCFTypeDictionaryValueCallBacks);
      SecItemDelete(delQuery);
      CFRelease(oldService);
      CFRelease(oldAccount);
      CFRelease(delQuery);
    }
    return value;
  }
}

bool Delete(const std::string& key, std::string* error) {
  bool ok = true;
  // Delete new
  {
    CFStringRef service = CFStringFromStd(kServiceName);
    CFStringRef account = CFStringFromStd(key);
    const void* keys[] = {kSecClass, kSecAttrService, kSecAttrAccount};
    const void* values[] = {kSecClassGenericPassword, service, account};
    CFDictionaryRef query = CFDictionaryCreate(kCFAllocatorDefault, keys, values, 3,
                                                &kCFTypeDictionaryKeyCallBacks,
                                                &kCFTypeDictionaryValueCallBacks);
    const OSStatus status = SecItemDelete(query);
    CFRelease(service);
    CFRelease(account);
    CFRelease(query);
    if (status != errSecSuccess && status != errSecItemNotFound) {
      if (error) *error = "SecItemDelete failed (" + std::to_string(status) + ")";
      ok = false;
    }
  }
  // Delete old as well (copy-then-delete cleanup)
  {
    CFStringRef service = CFStringFromStd(kOldServiceName);
    CFStringRef account = CFStringFromStd(key);
    const void* keys[] = {kSecClass, kSecAttrService, kSecAttrAccount};
    const void* values[] = {kSecClassGenericPassword, service, account};
    CFDictionaryRef query = CFDictionaryCreate(kCFAllocatorDefault, keys, values, 3,
                                                &kCFTypeDictionaryKeyCallBacks,
                                                &kCFTypeDictionaryValueCallBacks);
    SecItemDelete(query);
    CFRelease(service);
    CFRelease(account);
    CFRelease(query);
  }
  return ok;
}

#else  // _WIN32, Release (OPENAXE_SECURE_STORAGE_USE_PLAIN_FILE excluded this already for Debug)

namespace {
// CRED_TYPE_GENERIC credentials are keyed by an app-chosen "target name"
// string - namespace it by service so this can't collide with an unrelated
// app's credentials on the same machine. Keys passed in here are always our
// own ASCII identifiers (e.g. "tone3000_refresh_token"), never user data.
std::wstring TargetNameFor(const std::string& key) {
  const std::string combined = std::string(kServiceName) + ":" + key;
  return std::wstring(combined.begin(), combined.end());
}
std::wstring OldTargetNameFor(const std::string& key) {
  const std::string combined = std::string(kOldServiceName) + ":" + key;
  return std::wstring(combined.begin(), combined.end());
}
}  // namespace

bool Store(const std::string& key, const std::string& value, std::string* error) {
  const std::wstring target = TargetNameFor(key);
  CREDENTIALW cred = {};
  cred.Type = CRED_TYPE_GENERIC;
  cred.TargetName = const_cast<LPWSTR>(target.c_str());
  cred.CredentialBlobSize = static_cast<DWORD>(value.size());
  cred.CredentialBlob = reinterpret_cast<LPBYTE>(const_cast<char*>(value.data()));
  cred.Persist = CRED_PERSIST_LOCAL_MACHINE;
  if (!CredWriteW(&cred, 0)) {
    if (error) *error = "CredWriteW failed (" + std::to_string(GetLastError()) + ")";
    return false;
  }
  // Copy-then-delete: remove old service entry only after verified new write.
  const std::wstring oldTarget = OldTargetNameFor(key);
  CredDeleteW(oldTarget.c_str(), CRED_TYPE_GENERIC, 0);
  return true;
}

std::optional<std::string> Load(const std::string& key, std::string* error) {
  // Try new service first
  {
    const std::wstring target = TargetNameFor(key);
    PCREDENTIALW cred = nullptr;
    if (CredReadW(target.c_str(), CRED_TYPE_GENERIC, 0, &cred)) {
      std::string value(reinterpret_cast<const char*>(cred->CredentialBlob), cred->CredentialBlobSize);
      CredFree(cred);
      return value;
    }
    const DWORD err = GetLastError();
    if (err != ERROR_NOT_FOUND) {
      if (error) *error = "CredReadW failed (" + std::to_string(err) + ")";
      return std::nullopt;
    }
  }
  // Fallback to old service, migrate on success
  {
    const std::wstring oldTarget = OldTargetNameFor(key);
    PCREDENTIALW cred = nullptr;
    if (!CredReadW(oldTarget.c_str(), CRED_TYPE_GENERIC, 0, &cred)) {
      const DWORD err = GetLastError();
      if (err == ERROR_NOT_FOUND) return std::nullopt;
      if (error) *error = "CredReadW failed (" + std::to_string(err) + ")";
      return std::nullopt;
    }
    std::string value(reinterpret_cast<const char*>(cred->CredentialBlob), cred->CredentialBlobSize);
    CredFree(cred);
    // Migrate: write to new, delete old only after verified write
    std::string migrateError;
    if (Store(key, value, &migrateError)) {
      CredDeleteW(oldTarget.c_str(), CRED_TYPE_GENERIC, 0);
    }
    return value;
  }
}

bool Delete(const std::string& key, std::string* error) {
  bool ok = true;
  const std::wstring target = TargetNameFor(key);
  if (!CredDeleteW(target.c_str(), CRED_TYPE_GENERIC, 0)) {
    const DWORD err = GetLastError();
    if (err != ERROR_NOT_FOUND) {
      if (error) *error = "CredDeleteW failed (" + std::to_string(err) + ")";
      ok = false;
    }
  }
  const std::wstring oldTarget = OldTargetNameFor(key);
  CredDeleteW(oldTarget.c_str(), CRED_TYPE_GENERIC, 0);
  return ok;
}

#endif

}  // namespace openaxe::secure_storage
