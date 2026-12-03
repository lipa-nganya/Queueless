// Destinations and product versions from the Queueless landing page.
(function () {
  const host = typeof location !== "undefined" ? location.hostname : "";
  const isLocal = host === "localhost" || host === "127.0.0.1";
  const isProduction = host.endsWith("queueless.co.ke") && !/^dev[.-]/.test(host);

  window.QUEUELESS_LANDING = {
    // Local: customer app on :3000. Production and develop: their own customer subdomains.
    customerUrl: isLocal
      ? "http://localhost:3000/"
      : isProduction
        ? "https://customer.queueless.co.ke/"
        : "https://dev-customer.queueless.co.ke/",
    vendorWebUrl: isLocal
      ? "http://localhost:3500/"
      : isProduction
        ? "https://vendor.queueless.co.ke"
        : "https://dev-vendor.queueless.co.ke",
    // Play Store listing for the customer app (public since Dec 2026).
    customerPlayUrl:
      "https://play.google.com/store/apps/details?id=tech.thewolfgang.queueless.customer",
    customerAppUrl:
      "https://play.google.com/store/apps/details?id=tech.thewolfgang.queueless.customer",
    vendorAppUrl:
      "https://play.google.com/store/apps/details?id=tech.thewolfgang.queueless.vendor",
    // Keep in sync with customer/config.js, vendor/config.js, admin/config.js and the Android versionNames.
    landingVersion: "2.1.3",
    customerAppVersion: "2.1.3",
    vendorWebVersion: "2.1.3",
    vendorAppVersion: "2.1.3",
  };
})();
