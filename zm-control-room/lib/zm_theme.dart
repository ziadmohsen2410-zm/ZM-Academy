// Flutter's latest stable channel currently flags the standard Material import as deprecated.
// Keep the standard Flutter Material API for Android compatibility while the SDK transition settles.
// ignore_for_file: deprecated_member_use

// Design tokens for the ZM AI Control Room.
//
// Two palettes, one file. Dark is the sky palette approved 7 Dec 2026 (deep
// space base, cyan primary, violet nebula atmosphere only). Light is the paper
// palette approved the same day (white surfaces on a pale sky, deep blue
// primary, shadows instead of glows). The app follows the phone's setting unless
// the user overrides it in الإعدادات.
//
// Screens read these tokens through ZmColors, which always resolves to the
// palette currently in force, so no screen file defines its own colours.

import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// One palette: every colour, gradient and backdrop value for one mode.
class ZmPalette {
  final Brightness brightness;

  final Color base;
  final Color surface;
  final Color surfaceHi;
  final Color hairline;

  final Color brand;
  final Color brandSoft;
  final Color onBrand;
  final Color atmosphere;

  /// The single live colour. Glow or gradient highlight only, never text.
  final Color accent;

  final Color text;
  final Color muted;
  final Color faint;
  final Color hint;
  final Color label;

  final Color run;
  final Color done;
  final Color doneSoft;
  final Color fail;

  final Color runTint;
  final Color doneTint;
  final Color failTint;
  final Color bubbleAgent;
  final Color bubbleUser;

  final LinearGradient primaryFill;
  final LinearGradient sendFill;
  final LinearGradient surfaceFill;

  /// Backdrop: the veil over the base, then the three radial washes.
  final List<Color> veil;
  final List<double> veilStops;
  final Color halo;
  final Color nebula;
  final Color wash;
  final double haloStop;
  final double nebulaStop;
  final double washStop;

  const ZmPalette({
    required this.brightness,
    required this.base,
    required this.surface,
    required this.surfaceHi,
    required this.hairline,
    required this.brand,
    required this.brandSoft,
    required this.onBrand,
    required this.atmosphere,
    required this.accent,
    required this.text,
    required this.muted,
    required this.faint,
    required this.hint,
    required this.label,
    required this.run,
    required this.done,
    required this.doneSoft,
    required this.fail,
    required this.runTint,
    required this.doneTint,
    required this.failTint,
    required this.bubbleAgent,
    required this.bubbleUser,
    required this.primaryFill,
    required this.sendFill,
    required this.surfaceFill,
    required this.veil,
    required this.veilStops,
    required this.halo,
    required this.nebula,
    required this.wash,
    required this.haloStop,
    required this.nebulaStop,
    required this.washStop,
  });

  /// Deep space. Approved 7 Dec 2026.
  static const ZmPalette dark = ZmPalette(
    brightness: Brightness.dark,
    base: Color(0xFF040A12),
    surface: Color(0xFF0A1622),
    surfaceHi: Color(0xFF0E1E2E),
    hairline: Color(0xFF17303F),
    brand: Color(0xFF35C8FF),
    brandSoft: Color(0xFF8FE3FF),
    onBrand: Color(0xFF041018),
    atmosphere: Color(0xFF5A2896),
    accent: Color(0xFF00E5FF),
    text: Color(0xFFEAF6FF),
    muted: Color(0xFF9BB2C7),
    faint: Color(0xFF7E97AD),
    hint: Color(0xFF7E97AD),
    label: Color(0xFFA9C2D6),
    run: Color(0xFFFFC65C),
    done: Color(0xFF35E0A1),
    doneSoft: Color(0xFF9BF3D2),
    fail: Color(0xFFFF6B7A),
    runTint: Color(0x1FFFC65C),
    doneTint: Color(0x1F35E0A1),
    failTint: Color(0x1FFF6B7A),
    bubbleAgent: Color(0xFF0B2533),
    bubbleUser: Color(0xFF101F2E),
    primaryFill: LinearGradient(
      begin: Alignment.topLeft,
      end: Alignment.bottomRight,
      colors: [Color(0xFF8FE3FF), Color(0xFF35C8FF), Color(0xFF1F9FE8)],
      stops: [0, 0.55, 1],
    ),
    sendFill: LinearGradient(
      begin: Alignment.topLeft,
      end: Alignment.bottomRight,
      colors: [Color(0xFF00E5FF), Color(0xFF1F9FE8)],
    ),
    surfaceFill: LinearGradient(
      begin: Alignment.topCenter,
      end: Alignment.bottomCenter,
      colors: [Color(0xFF0E1E2E), Color(0xFF0A1622)],
    ),
    veil: [Color(0xFF071019), Color(0xFF040A12), Color(0xFF03070D)],
    veilStops: [0, 0.42, 1],
    halo: Color(0x2B00E5FF),
    nebula: Color(0x335A2896),
    wash: Color(0x1235C8FF),
    haloStop: 0.62,
    nebulaStop: 0.58,
    washStop: 0.60,
  );

  /// Paper sky. Approved 7 Dec 2026. Shadows carry depth here; the accent
  /// appears only as a thin cyan ring.
  static const ZmPalette light = ZmPalette(
    brightness: Brightness.light,
    base: Color(0xFFF1F7FC),
    surface: Color(0xFFFFFFFF),
    surfaceHi: Color(0xFFFBFDFF),
    hairline: Color(0xFFD8E7F1),
    brand: Color(0xFF0A76B8),
    brandSoft: Color(0xFF0E6FA8),
    onBrand: Color(0xFFFFFFFF),
    atmosphere: Color(0xFF5A3CBE),
    accent: Color(0xFF00A6C9),
    text: Color(0xFF0B1C27),
    muted: Color(0xFF4E6575),
    faint: Color(0xFF58727F),
    hint: Color(0xFF58727F),
    label: Color(0xFF3A5768),
    run: Color(0xFF965A00),
    done: Color(0xFF0B7F58),
    doneSoft: Color(0xFF35A57F),
    fail: Color(0xFFC62836),
    runTint: Color(0x1F965A00),
    doneTint: Color(0x1F0B7F58),
    failTint: Color(0x1FC62836),
    bubbleAgent: Color(0xFFE3F4FD),
    bubbleUser: Color(0xFFEEF3F7),
    primaryFill: LinearGradient(
      begin: Alignment.topLeft,
      end: Alignment.bottomRight,
      colors: [Color(0xFF0A76B8), Color(0xFF075583)],
    ),
    sendFill: LinearGradient(
      begin: Alignment.topLeft,
      end: Alignment.bottomRight,
      colors: [Color(0xFF0A76B8), Color(0xFF075583)],
    ),
    surfaceFill: LinearGradient(
      begin: Alignment.topCenter,
      end: Alignment.bottomCenter,
      colors: [Color(0xFFFFFFFF), Color(0xFFFBFDFF)],
    ),
    veil: [Color(0xFFF7FBFE), Color(0xFFF1F7FC), Color(0xFFEBF3F9)],
    veilStops: [0, 0.45, 1],
    halo: Color(0x1A00A6C9),
    nebula: Color(0x0D5A3CBE),
    wash: Color(0x0D0773A3),
    haloStop: 0.62,
    nebulaStop: 0.58,
    washStop: 0.60,
  );
}

/// The palette in force. Set by the app root before each build.
ZmPalette _palette = ZmPalette.dark;

/// Read the palette in force. Screens use ZmColors, not this.
ZmPalette get zmPalette => _palette;

/// Set the palette in force. Called by the app root only.
void setZmPalette(ZmPalette palette) {
  _palette = palette;
}

/// Every colour the app uses, resolved against the palette in force.
abstract final class ZmColors {
  static Color get base => _palette.base;
  static Color get surface => _palette.surface;
  static Color get surfaceHi => _palette.surfaceHi;
  static Color get hairline => _palette.hairline;

  static Color get brand => _palette.brand;
  static Color get brandSoft => _palette.brandSoft;
  static Color get onBrand => _palette.onBrand;
  static Color get atmosphere => _palette.atmosphere;
  static Color get accent => _palette.accent;

  static Color get text => _palette.text;
  static Color get muted => _palette.muted;
  static Color get faint => _palette.faint;
  static Color get hint => _palette.hint;
  static Color get label => _palette.label;

  static Color get run => _palette.run;
  static Color get done => _palette.done;
  static Color get doneSoft => _palette.doneSoft;
  static Color get fail => _palette.fail;

  static Color get runTint => _palette.runTint;
  static Color get doneTint => _palette.doneTint;
  static Color get failTint => _palette.failTint;
  static Color get bubbleAgent => _palette.bubbleAgent;
  static Color get bubbleUser => _palette.bubbleUser;

  static LinearGradient get primaryFill => _palette.primaryFill;
  static LinearGradient get sendFill => _palette.sendFill;
  static LinearGradient get surfaceFill => _palette.surfaceFill;
}

/// Corner radii. One scale for the whole app.
abstract final class ZmRadius {
  static const double card = 20;
  static const double field = 26;
  static const double button = 16;
  static const double pill = 999;
  static const double sheet = 28;
}

abstract final class ZmType {
  // Five sizes, three visual tiers: a heading, a title, and small supporting
  // text. Anything outside this scale is a mistake, not a choice.
  static const double display = 23;
  static const double title = 15;
  static const double body = 13.5;
  static const double meta = 11.5;
  static const double micro = 10;
}

/// Appearance choice: follow the phone, or force one mode.
enum ZmMode { system, light, dark }

const String _modeKey = 'zm_mode';

/// The user's appearance choice, live for the whole app.
final ValueNotifier<ZmMode> zmMode = ValueNotifier<ZmMode>(ZmMode.system);

/// Load the saved appearance choice before the first build.
Future<void> loadZmMode() async {
  try {
    final prefs = await SharedPreferences.getInstance();
    final saved = prefs.getString(_modeKey);
    switch (saved) {
      case 'light':
        zmMode.value = ZmMode.light;
        break;
      case 'dark':
        zmMode.value = ZmMode.dark;
        break;
      default:
        zmMode.value = ZmMode.system;
    }
  } catch (_) {
    zmMode.value = ZmMode.system;
  }
}

/// Change the appearance choice and remember it.
Future<void> setZmMode(ZmMode mode) async {
  zmMode.value = mode;
  try {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_modeKey, mode.name);
  } catch (_) {
    // A failed save only means the choice is not remembered next launch.
  }
}

/// Resolve the choice against the phone's own setting.
Brightness zmBrightnessFor(ZmMode mode, Brightness platform) => switch (mode) {
  ZmMode.light => Brightness.light,
  ZmMode.dark => Brightness.dark,
  ZmMode.system => platform,
};

/// The palette for a brightness.
ZmPalette zmPaletteFor(Brightness brightness) =>
    brightness == Brightness.light ? ZmPalette.light : ZmPalette.dark;

/// The app theme. Screens must not define their own ThemeData or palette.
ThemeData zmTheme() {
  final p = _palette;
  final scheme = ColorScheme(
    brightness: p.brightness,
    primary: p.brand,
    onPrimary: p.onBrand,
    secondary: p.brandSoft,
    onSecondary: p.onBrand,
    surface: p.surface,
    onSurface: p.text,
    error: p.fail,
    onError: p.onBrand,
  );
  return ThemeData(
    brightness: p.brightness,
    useMaterial3: true,
    fontFamily: 'Roboto',
    colorScheme: scheme,
    // The backdrop paints the background, so the scaffold stays transparent.
    scaffoldBackgroundColor: Colors.transparent,
    textTheme: TextTheme(
      displaySmall: TextStyle(fontSize: ZmType.display, fontWeight: FontWeight.w800, height: 1.25, color: p.text),
      titleMedium: TextStyle(fontSize: ZmType.title, fontWeight: FontWeight.w700, height: 1.3, color: p.text),
      bodyLarge: TextStyle(fontSize: ZmType.body, height: 1.45, color: p.text),
      bodyMedium: TextStyle(fontSize: ZmType.body, height: 1.45, color: p.text),
      bodySmall: TextStyle(fontSize: ZmType.meta, height: 1.4, color: p.muted),
      labelLarge: TextStyle(fontSize: ZmType.meta, fontWeight: FontWeight.w600, color: p.text),
      labelSmall: TextStyle(fontSize: ZmType.micro, letterSpacing: 1.2, color: p.label),
    ),
    appBarTheme: AppBarTheme(
      backgroundColor: Colors.transparent,
      foregroundColor: p.text,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      scrolledUnderElevation: 0,
    ),
    cardTheme: CardThemeData(
      color: p.surface,
      elevation: 0,
      surfaceTintColor: Colors.transparent,
      shadowColor: p.brightness == Brightness.light
          ? const Color(0x14092A3C)
          : Colors.black,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(ZmRadius.card),
        side: BorderSide(color: p.hairline),
      ),
    ),
    dividerTheme: DividerThemeData(color: p.hairline, thickness: 1),
    progressIndicatorTheme: ProgressIndicatorThemeData(color: p.brand),
    snackBarTheme: SnackBarThemeData(
      backgroundColor: p.surfaceHi,
      contentTextStyle: TextStyle(color: p.text, fontSize: ZmType.body),
      actionTextColor: p.brandSoft,
      behavior: SnackBarBehavior.floating,
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: p.surface,
      hintStyle: TextStyle(color: p.hint, fontSize: ZmType.body),
      contentPadding: const EdgeInsets.symmetric(horizontal: 18, vertical: 14),
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(ZmRadius.field),
        borderSide: BorderSide(color: p.hairline),
      ),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(ZmRadius.field),
        borderSide: BorderSide(color: p.hairline),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(ZmRadius.field),
        borderSide: BorderSide(color: p.brand),
      ),
    ),
  );
}

/// The backdrop: the veil over the base, then the halo, the atmosphere and the
/// low wash. Wrapped around every route by MaterialApp.builder, so it paints
/// behind the UI and never affects layout.
///
/// One live element per screen is the rule, and this backdrop is it: a cyan
/// bloom in dark, a cyan ring in light. Nothing else in the body adds a second.
Widget zmBackdrop(BuildContext context, Widget? child) => Stack(
  fit: StackFit.expand,
  children: [
    DecoratedBox(decoration: BoxDecoration(color: ZmColors.base)),
    DecoratedBox(
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: zmPalette.veil,
          stops: zmPalette.veilStops,
        ),
      ),
    ),
    LayoutBuilder(
      builder: (context, box) {
        final w = box.maxWidth.isFinite ? box.maxWidth : 400.0;
        final h = box.maxHeight.isFinite ? box.maxHeight : 800.0;
        final p = zmPalette;
        return Stack(
          children: [
            // Cyan halo, top right: 760x620 centred at 88% -12%.
            Positioned(
              left: w * 0.88 - 380,
              top: h * -0.12 - 310,
              width: 760,
              height: 620,
              child: DecoratedBox(
                decoration: BoxDecoration(
                  gradient: RadialGradient(
                    colors: [p.halo, p.halo.withAlpha(0)],
                    stops: [0, p.haloStop],
                  ),
                ),
              ),
            ),
            // Atmosphere, top left: 700x560 centred at 6% -6%.
            Positioned(
              left: w * 0.06 - 350,
              top: h * -0.06 - 280,
              width: 700,
              height: 560,
              child: DecoratedBox(
                decoration: BoxDecoration(
                  gradient: RadialGradient(
                    colors: [p.nebula, p.nebula.withAlpha(0)],
                    stops: [0, p.nebulaStop],
                  ),
                ),
              ),
            ),
            // Low wash behind the composer: 900x700 centred at 50% 118%.
            Positioned(
              left: w * 0.5 - 450,
              top: h * 1.18 - 350,
              width: 900,
              height: 700,
              child: DecoratedBox(
                decoration: BoxDecoration(
                  gradient: RadialGradient(
                    colors: [p.wash, p.wash.withAlpha(0)],
                    stops: [0, p.washStop],
                  ),
                ),
              ),
            ),
          ],
        );
      },
    ),
    child ?? const SizedBox.shrink(),
  ],
);
