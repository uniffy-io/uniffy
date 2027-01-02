const { cp } = require("node:fs/promises");
const path = require("node:path");
const { AndroidConfig, withAndroidStyles, withDangerousMod } = require("expo/config-plugins");

const APP_THEME_ITEMS = {
  alertDialogTheme: "@style/ThemeOverlay.Uniffy.Dialog",
  // React Native builds the title with the theme of the activity, not with the one of the dialog.
  "android:windowTitleStyle": "@style/Widget.Uniffy.Dialog.Title",
};

/** Gives the system dialogs of Android the shape and the colors of the app. */
module.exports = function withDialogTheme(config) {
  const themed = withAndroidStyles(config, (mod) => {
    for (const [name, value] of Object.entries(APP_THEME_ITEMS)) {
      mod.modResults = AndroidConfig.Styles.assignStylesValue(mod.modResults, {
        add: true,
        parent: AndroidConfig.Styles.getAppThemeGroup(),
        name,
        value,
      });
    }
    return mod;
  });
  return withDangerousMod(themed, [
    "android",
    async (mod) => {
      const resources = path.join(mod.modRequest.platformProjectRoot, "app/src/main/res");
      await cp(path.join(__dirname, "res"), resources, { recursive: true });
      return mod;
    },
  ]);
};
