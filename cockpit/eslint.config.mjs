// Copyright (c) 2026 gluster-block contributors, GPL-2.0-only OR LGPL-3.0-or-later

import js from "@eslint/js";
import globals from "globals";
import react from "eslint-plugin-react";
import reactHooks from "eslint-plugin-react-hooks";

export default [
    { ignores: ["dist/", "node_modules/", "test-results/", "playwright-report/"] },
    js.configs.recommended,
    {
        files: ["src/**/*.{js,jsx}"],
        plugins: { react, "react-hooks": reactHooks },
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: "module",
            parserOptions: { ecmaFeatures: { jsx: true } },
            /* cockpit: declared with a global comment where it is used */
            globals: { ...globals.browser },
        },
        settings: { react: { version: "18" } },
        rules: {
            ...react.configs.recommended.rules,
            ...react.configs["jsx-runtime"].rules,
            ...reactHooks.configs.recommended.rules,
            "react/prop-types": "off",
            "no-unused-vars": ["error", { varsIgnorePattern: "^React$", caughtErrors: "none" }],
        },
    },
    {
        files: ["test/**/*.{js,mjs}", "build.mjs", "*.config.mjs"],
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: "module",
            globals: { ...globals.node, ...globals.browser },
        },
    },
];
