# Homebrew formula for Xoras Sentry, installed from the published npm package.
# Sealed in: one exact version, one tarball, checked against its sha256. The package has no
# dependencies, so nothing else is downloaded. Not published to any tap yet: see README.md here.
class XorasSentry < Formula
  desc "Find leaked keys and passwords in your code and its git history, on your Mac"
  homepage "https://github.com/aoxendine3/xoras-sentry"
  url "https://registry.npmjs.org/xoras-sentry/-/xoras-sentry-2.1.0.tgz"
  sha256 "9c9f58da63190d00c5267d19d312f8cf6df4e6dbd2facbac7b73a16b8a3819e5"
  license "MIT"

  depends_on "node"

  def install
    system "npm", "install", *std_npm_args
    bin.install_symlink libexec.glob("bin/*")
  end

  test do
    assert_match "v#{version}", shell_output("#{bin}/xoras-sentry --version")
    # A made-up key in a scratch folder: Sentry must find it, name the file, and fail the check.
    (testpath/"config.js").write "module.exports = { stripe: \"sk_l" + "ive_QQQQQQbcdefghijkmnopqrstuvwxyz2345\" };\n"
    out = shell_output("#{bin}/xoras-sentry #{testpath}", 1)
    assert_match "config.js:1", out
    refute_match "bcdefghijkmnopqrstuvwxyz2345", out
  end
end
