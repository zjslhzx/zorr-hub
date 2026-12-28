import unittest

import main


class LiveConfigTests(unittest.TestCase):
    def test_valid_live_config(self):
        token, guild_id, channel_ids = main.resolve_live_config({
            "DISCORD_TOKEN": "  token-value  ",
            "GUILD_ID": "123",
            "CHANNEL_IDS": "456, 789,456",
        })
        self.assertEqual(token, "token-value")
        self.assertEqual((guild_id, channel_ids), (123, [456, 789]))

    def test_legacy_single_channel_and_optional_guild(self):
        token, guild_id, channel_ids = main.resolve_live_config({
            "DISCORD_TOKEN": "token",
            "CHANNEL_ID": "456",
        })
        self.assertEqual((token, guild_id, channel_ids), ("token", 0, [456]))

    def test_missing_token_is_actionable(self):
        with self.assertRaises(main.ConfigError) as caught:
            main.resolve_live_config({"GUILD_ID": "123", "CHANNEL_IDS": "456"})
        self.assertIn("DISCORD_TOKEN", str(caught.exception))

    def test_missing_channel_ids_is_actionable(self):
        with self.assertRaises(main.ConfigError) as caught:
            main.resolve_live_config({"DISCORD_TOKEN": "token"})
        self.assertIn("CHANNEL_IDS", str(caught.exception))
        self.assertIn("must be set", str(caught.exception))

    def test_malformed_ids_are_rejected(self):
        guild_cases = ["not-a-number", "²", "123.0", "0", "-5"]
        for value in guild_cases:
            values = {"DISCORD_TOKEN": "token", "GUILD_ID": value, "CHANNEL_IDS": "456"}
            with self.subTest(name="GUILD_ID", value=value):
                with self.assertRaises(main.ConfigError) as caught:
                    main.resolve_live_config(values)
                self.assertIn("GUILD_ID", str(caught.exception))
        channel_cases = ["0", "²", "12 34", "123.0", "-5", "456,,789", "456,abc"]
        for value in channel_cases:
            values = {"DISCORD_TOKEN": "token", "GUILD_ID": "123", "CHANNEL_IDS": value}
            with self.subTest(name="CHANNEL_IDS", value=value):
                with self.assertRaises(main.ConfigError) as caught:
                    main.resolve_live_config(values)
                self.assertIn("CHANNEL_IDS", str(caught.exception))
        for value in ["0", "²", "12 34", "123.0", "-5"]:
            values = {"DISCORD_TOKEN": "token", "CHANNEL_ID": value}
            with self.subTest(name="CHANNEL_ID", value=value):
                with self.assertRaises(main.ConfigError) as caught:
                    main.resolve_live_config(values)
                self.assertIn("CHANNEL_ID", str(caught.exception))

    def test_module_defaults_ignore_malformed_ids(self):
        self.assertEqual(main._settings_int("UNSET_SETTING"), 0)
        self.assertEqual(main._parse_id("²"), None)
        self.assertEqual(main._parse_id(" 123 "), 123)
        self.assertEqual(main._parse_id("0"), None)
        self.assertEqual(main._parse_id("9" * 5000), None)


class ApiTokenTests(unittest.TestCase):
    def test_api_token_is_required_only_when_requested(self):
        with self.assertRaises(main.ConfigError) as caught:
            main.require_api_token({})
        self.assertIn("API_TOKEN", str(caught.exception))
        self.assertEqual(main.require_api_token({"API_TOKEN": " secret "}), "secret")


if __name__ == "__main__":
    unittest.main()
