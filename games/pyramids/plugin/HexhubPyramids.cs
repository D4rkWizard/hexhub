// Hexhub trainer plugin for "How They Built the Pyramids" (BepInEx 5, Mono).
// Training automation:
//  - Treadmill: taps fast enough that the runner always keeps up with the belt (uses the game's own
//    TestTapsPerSecond hook), so the run never slips and the belt reaches its top speed.
//  - Weights: presses exactly when the needle passes the sweet spot this frame (needle set onto the spot,
//    like the game's own TestPress(dead: true)) -> every rep is "Perfect".
// Hexhub talks to the plugin through two small text files next to BepInEx.cfg:
//  BepInEx/config/hexhub-pyramids.ini      (Hexhub -> plugin: treadmill=1, weights=1)
//  BepInEx/config/hexhub-pyramids-state.ini (plugin -> Hexhub: what is active right now)
// Hotkeys in game: F6 = treadmill automation, F7 = weights automation (written back to the .ini).
// Built with the .NET Framework csc (C# 5) – see build.ps1. No game files are changed.
using System;
using System.IO;
using System.Reflection;
using System.Text;
using BepInEx;
using HarmonyLib;
using UnityEngine;

namespace Hexhub.Pyramids
{
    [BepInPlugin("darkwizard.hexhub.pyramids", "Hexhub Pyramids", "1.0.0")]
    public class Plugin : BaseUnityPlugin
    {
        public const string Version = "1.0.0";
        internal static Plugin Inst;
        internal static bool Treadmill, Weights;

        // live state for Hexhub
        internal static string Mode = "";
        internal static float ModeSeen;
        internal static float Belt, BeltMax, Runner;
        internal static int Combo, Reps, Perfects, Taps;

        static string cfgPath, statePath;
        static DateTime cfgStamp;
        float nextPoll, nextState;
        string toast; float toastUntil;
        PropertyInfo kbCurrent; MethodInfo kbIndexer; Type keyEnum; bool kbTried;
        bool f6Down, f7Down;

        void Awake()
        {
            Inst = this;
            cfgPath = Path.Combine(Paths.ConfigPath, "hexhub-pyramids.ini");
            statePath = Path.Combine(Paths.ConfigPath, "hexhub-pyramids-state.ini");
            ReadConfig(true);
            try
            {
                var h = new Harmony("darkwizard.hexhub.pyramids");
                Patch(h, "Pyramid.Training.TreadmillMode", "TreadPrefix");
                Patch(h, "Pyramid.Training.WeightsMode", "WeightsPrefix");
            }
            catch (Exception e) { Logger.LogError("Hexhub: patch failed: " + e); }
            Logger.LogInfo("Hexhub Pyramids " + Version + " loaded (treadmill=" + Treadmill + ", weights=" + Weights + ")");
        }

        void Patch(Harmony h, string type, string prefix)
        {
            var t = AccessTools.TypeByName(type);
            if (t == null) { Logger.LogWarning("Hexhub: type not found: " + type); return; }
            var m = AccessTools.Method(t, "TickGame");
            if (m == null) { Logger.LogWarning("Hexhub: TickGame not found on " + type); return; }
            h.Patch(m, new HarmonyMethod(typeof(Patches).GetMethod(prefix, BindingFlags.Static | BindingFlags.Public)));
        }

        void Update()
        {
            float now = Time.unscaledTime;
            if (now >= nextPoll) { nextPoll = now + 0.5f; ReadConfig(false); }
            Hotkeys();
            if (now - ModeSeen > 0.5f) Mode = "";
            if (now >= nextState) { nextState = now + 0.5f; WriteState(); }
        }

        void OnGUI()
        {
            if (toast == null || Time.unscaledTime > toastUntil) return;
            var st = new GUIStyle(GUI.skin.box);
            st.fontSize = 18; st.alignment = TextAnchor.MiddleCenter; st.normal.textColor = Color.white;
            var r = new Rect(Screen.width / 2f - 230, 40, 460, 44);
            var old = GUI.color; GUI.color = new Color(0.55f, 0.3f, 0.95f, 0.95f);
            GUI.Box(r, "", st); GUI.color = old;
            GUI.Label(r, toast, st);
        }

        void Toast(string s) { toast = s; toastUntil = Time.unscaledTime + 2.5f; }

        // F6 / F7 through the Input System (the game does not use the legacy input manager) – via reflection
        void Hotkeys()
        {
            if (!kbTried)
            {
                kbTried = true;
                try
                {
                    var kb = AccessTools.TypeByName("UnityEngine.InputSystem.Keyboard");
                    keyEnum = AccessTools.TypeByName("UnityEngine.InputSystem.Key");
                    if (kb != null && keyEnum != null)
                    {
                        kbCurrent = kb.GetProperty("current", BindingFlags.Static | BindingFlags.Public);
                        kbIndexer = kb.GetMethod("get_Item", new[] { keyEnum });
                    }
                }
                catch (Exception e) { Logger.LogWarning("Hexhub: no keyboard: " + e.Message); }
            }
            if (kbCurrent == null || kbIndexer == null) return;
            try
            {
                var kb = kbCurrent.GetValue(null, null);
                if (kb == null) return;
                bool f6 = Pressed(kb, "F6"), f7 = Pressed(kb, "F7");
                if (f6 && !f6Down) { Treadmill = !Treadmill; SaveConfig(); Toast("Hexhub · Laufband-Automatik " + (Treadmill ? "AN" : "AUS")); }
                if (f7 && !f7Down) { Weights = !Weights; SaveConfig(); Toast("Hexhub · Perfekt heben " + (Weights ? "AN" : "AUS")); }
                f6Down = f6; f7Down = f7;
            }
            catch { }
        }

        bool Pressed(object kb, string key)
        {
            var ctrl = kbIndexer.Invoke(kb, new[] { Enum.Parse(keyEnum, key) });
            if (ctrl == null) return false;
            var p = ctrl.GetType().GetProperty("isPressed");
            return p != null && (bool)p.GetValue(ctrl, null);
        }

        static void ReadConfig(bool first)
        {
            try
            {
                if (!File.Exists(cfgPath)) { if (first) SaveConfig(); return; }
                var stamp = File.GetLastWriteTimeUtc(cfgPath);
                if (!first && stamp == cfgStamp) return;
                cfgStamp = stamp;
                bool t = Treadmill, w = Weights;
                foreach (var raw in File.ReadAllLines(cfgPath))
                {
                    var line = raw.Trim();
                    int eq = line.IndexOf('=');
                    if (eq <= 0) continue;
                    var k = line.Substring(0, eq).Trim().ToLowerInvariant();
                    var v = line.Substring(eq + 1).Trim();
                    bool on = v == "1" || v.Equals("true", StringComparison.OrdinalIgnoreCase);
                    if (k == "treadmill") t = on;
                    else if (k == "weights") w = on;
                }
                if (!first && Inst != null)
                {
                    if (t != Treadmill) Inst.Toast("Hexhub · Laufband-Automatik " + (t ? "AN" : "AUS"));
                    if (w != Weights) Inst.Toast("Hexhub · Perfekt heben " + (w ? "AN" : "AUS"));
                }
                Treadmill = t; Weights = w;
            }
            catch { }
        }

        static void SaveConfig()
        {
            try
            {
                File.WriteAllText(cfgPath, "# Hexhub: training automation (F6 / F7 in game)\r\ntreadmill=" + (Treadmill ? 1 : 0) + "\r\nweights=" + (Weights ? 1 : 0) + "\r\n");
                cfgStamp = File.GetLastWriteTimeUtc(cfgPath);
            }
            catch { }
        }

        static void WriteState()
        {
            try
            {
                var sb = new StringBuilder();
                sb.Append("version=").Append(Version).Append("\r\n");
                sb.Append("time=").Append(DateTime.UtcNow.ToString("o")).Append("\r\n");
                sb.Append("treadmill=").Append(Treadmill ? 1 : 0).Append("\r\n");
                sb.Append("weights=").Append(Weights ? 1 : 0).Append("\r\n");
                sb.Append("mode=").Append(Mode).Append("\r\n");
                var ic = System.Globalization.CultureInfo.InvariantCulture;
                sb.Append("belt=").Append(Belt.ToString("0.00", ic)).Append("\r\n");
                sb.Append("beltMax=").Append(BeltMax.ToString("0.00", ic)).Append("\r\n");
                sb.Append("runner=").Append(Runner.ToString("0.00", ic)).Append("\r\n");
                sb.Append("taps=").Append(Taps).Append("\r\n");
                sb.Append("combo=").Append(Combo).Append("\r\n");
                sb.Append("reps=").Append(Reps).Append("\r\n");
                sb.Append("perfects=").Append(Perfects).Append("\r\n");
                var tmp = statePath + ".tmp";
                File.WriteAllText(tmp, sb.ToString());
                if (File.Exists(statePath)) File.Delete(statePath);
                File.Move(tmp, statePath);
            }
            catch { }
        }
    }

    public static class Patches
    {
        const BindingFlags F = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.FlattenHierarchy;
        static FieldInfo fTuning, fBelt, fRunner, fTestTaps, fTaps;
        static FieldInfo fBeltMax, fMetresPerTap;
        static FieldInfo fNeedle, fDir, fSpot, fCombo, fReps, fLock;
        static MethodInfo mEnded, mNeedleSpeed, mTestPress;
        static bool tapsOurs;

        static FieldInfo Fld(Type t, string n)
        {
            for (var x = t; x != null; x = x.BaseType) { var f = x.GetField(n, F); if (f != null) return f; }
            return null;
        }
        static MethodInfo Mth(Type t, string n)
        {
            for (var x = t; x != null; x = x.BaseType) { var m = x.GetMethod(n, F); if (m != null) return m; }
            return null;
        }
        static bool Ended(object mode) { return mEnded != null && (bool)mEnded.Invoke(mode, null); }

        // TreadmillMode.TickGame(float dt)
        public static void TreadPrefix(object __instance, float dt)
        {
            try
            {
                var t = __instance.GetType();
                if (fTestTaps == null)
                {
                    fTuning = Fld(t, "Tuning"); fBelt = Fld(t, "_belt"); fRunner = Fld(t, "_runner"); fTaps = Fld(t, "_taps");
                    fTestTaps = Fld(t, "<TestTapsPerSecond>k__BackingField");
                    mEnded = mEnded ?? Mth(t, "get_Ended");
                }
                var tuning = fTuning.GetValue(__instance);
                if (fBeltMax == null) { fBeltMax = Fld(tuning.GetType(), "beltMaxSpeed"); fMetresPerTap = Fld(tuning.GetType(), "metresPerTap"); }
                float beltMax = (float)fBeltMax.GetValue(tuning);
                float perTap = Math.Max(0.01f, (float)fMetresPerTap.GetValue(tuning));

                Plugin.Mode = "treadmill"; Plugin.ModeSeen = Time.unscaledTime;
                Plugin.Belt = (float)fBelt.GetValue(__instance); Plugin.BeltMax = beltMax;
                Plugin.Runner = (float)fRunner.GetValue(__instance); Plugin.Taps = (int)fTaps.GetValue(__instance);

                if (Plugin.Treadmill && !Ended(__instance))
                {
                    // steady cadence = taps per second -> runner = tps * metresPerTap; 30 % headroom over the top belt speed
                    float tps = Mathf.Clamp(beltMax / perTap * 1.3f, 4f, 40f);
                    fTestTaps.SetValue(__instance, tps);
                    tapsOurs = true;
                }
                else if (tapsOurs)
                {
                    fTestTaps.SetValue(__instance, 0f);
                    tapsOurs = false;
                }
            }
            catch (Exception e) { Fail("treadmill", e); }
        }

        // WeightsMode.TickGame(float dt) – runs before the needle moves this frame
        public static void WeightsPrefix(object __instance, float dt)
        {
            try
            {
                var t = __instance.GetType();
                if (fNeedle == null)
                {
                    fTuning = fTuning ?? Fld(t, "Tuning");
                    fNeedle = Fld(t, "_needle"); fDir = Fld(t, "_dir"); fSpot = Fld(t, "_spot");
                    fCombo = Fld(t, "_combo"); fReps = Fld(t, "_reps"); fLock = Fld(t, "_lockUntil");
                    mTestPress = Mth(t, "TestPress");
                    mEnded = mEnded ?? Mth(t, "get_Ended");
                }
                int combo = (int)fCombo.GetValue(__instance);
                Plugin.Mode = "weights"; Plugin.ModeSeen = Time.unscaledTime;
                Plugin.Combo = combo; Plugin.Reps = (int)fReps.GetValue(__instance);
                if (!Plugin.Weights || Ended(__instance)) return;
                if (Time.time < (float)fLock.GetValue(__instance)) return;

                var tuning = fTuning.GetValue(__instance);
                if (mNeedleSpeed == null) mNeedleSpeed = Mth(tuning.GetType(), "NeedleSpeed");
                float speed = (float)mNeedleSpeed.Invoke(tuning, new object[] { combo });
                float needle = (float)fNeedle.GetValue(__instance), dir = (float)fDir.GetValue(__instance), spot = (float)fSpot.GetValue(__instance);
                float next = needle + dir * speed * dt;

                // does the needle pass the spot during this frame (including the bounce at 0 / 1)?
                bool hit;
                if (dir > 0) hit = next > 1f ? (spot >= needle || spot >= 2f - next) : (spot >= needle && spot <= next);
                else hit = next < 0f ? (spot <= needle || spot <= -next) : (spot <= needle && spot >= next);
                if (!hit) return;

                // TestPress(dead: true) puts the needle onto the spot and presses -> Perfect
                var ok = mTestPress.Invoke(__instance, new object[] { true });
                if (ok is bool && (bool)ok) Plugin.Perfects++;
            }
            catch (Exception e) { Fail("weights", e); }
        }

        static float lastFail;
        static void Fail(string what, Exception e)
        {
            if (Time.unscaledTime - lastFail < 5f) return;
            lastFail = Time.unscaledTime;
            UnityEngine.Debug.LogError("Hexhub Pyramids (" + what + "): " + e);
        }
    }
}
