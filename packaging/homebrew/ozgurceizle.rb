cask "ozgurceizle" do
  arch arm: "aarch64", intel: "x64"

  version "1.9.0"
  # Replace :no_check with the release DMG SHA256 checksums when publishing a release.
  sha256 arm:   :no_check,
         intel: :no_check

  url "https://github.com/ozgurceizle/ozgurceizle/releases/download/v#{version}/Ozgurceizle_#{version}_#{arch}.dmg",
      verified: "github.com/ozgurceizle/ozgurceizle/"
  name "Özgürce İzle"
  desc "Açık kaynaklı, reklamsız film, dizi ve canlı TV istemcisi"
  homepage "https://ozgurceizle.github.io/ozgurceizle/"

  livecheck do
    url :url
    strategy :github_latest
  end

  auto_updates true
  depends_on macos: ">= :catalina"

  app "Ozgurceizle.app"

  postflight do
    # Ad-hoc signed release: clear Gatekeeper quarantine flag so macOS opens cleanly.
    system_command "/usr/bin/xattr",
                   args: ["-cr", "#{appdir}/Ozgurceizle.app"],
                   sudo: false
  end

  zap trash: [
    "~/Library/Application Support/com.ozgurceizle.app",
    "~/Library/Caches/com.ozgurceizle.app",
    "~/Library/Preferences/com.ozgurceizle.app.plist",
    "~/Library/WebKit/com.ozgurceizle.app",
  ]
end
