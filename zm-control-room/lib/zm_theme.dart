// Flutter's latest stable channel currently flags the standard Material import as deprecated.
// Keep the standard Flutter Material API for Android compatibility while the SDK transition settles.
// ignore_for_file: deprecated_member_use

// Design tokens for the ZM AI Control Room.
//
// Direction E, approved 7 Dec 2026: deep-space base, blue primary, red-violet
// atmosphere only. Red never carries a status, so running / done / failed keep
// their own hues and the brand hue stays reserved for actions and structure.
//
// Every colour and type size the app uses is defined here and reaches the
// screens through ThemeData or these constants, so a future palette change is
// one file, not a sweep through every screen.

import 'package:flutter/material.dart';

abstract final class ZmColors {
  // Sky palette, approved 7 Dec 2026: deeper space base, cyan primary, violet
  // nebula atmosphere only. Red never carries a status, so running / done /
  // failed keep their own hues and the brand hue stays reserved for actions and
  // structure. The accent is for a single glow or gradient highlight per screen
  // and nothing else.
  static const Color base = Color(0xFF040A12);
  static const Color surface = Color(0xFF0A1622);
  static const Color surfaceHi = Color(0xFF0E1E2E);
  static const Color hairline = Color(0xFF17303F);

  // Brand. The cyan carries actions, links and structure; the violet is
  // atmosphere only and never paints text, icons or a status.
  static const Color brand = Color(0xFF35C8FF);
  static const Color brandSoft = Color(0xFF8FE3FF);
  static const Color onBrand = Color(0xFF041018);
  static const Color atmosphere = Color(0xFF5A2896);

  // The one glow colour. Highlight and gradient accent only.
  static const Color accent = Color(0xFF00E5FF);

  // Text tiers, measured against base.
  static const Color text = Color(0xFFEAF6FF);
  static const Color muted = Color(0xFF9BB2C7);
  static const Color faint = Color(0xFF7E97AD);
  static const Color hint = Color(0xFF7E97AD);
  static const Color label = Color(0xFFA9C2D6);

  // Status vocabulary, deliberately outside the brand hue.
  static const Color run = Color(0xFFFFC65C);
  static const Color done = Color(0xFF35E0A1);
  static const Color doneSoft = Color(0xFF9BF3D2);
  static const Color fail = Color(0xFFFF6B7A);

  // Status tints and the two chat bubble fills.
  static const Color runTint = Color(0x1FFFC65C);
  static const Color doneTint = Color(0x1F35E0A1);
  static const Color failTint = Color(0x1FFF6B7A);
  static const Color bubbleAgent = Color(0xFF0B2533);
  static const Color bubbleUser = Color(0xFF101F2E);

  // Gradients. Primary actions run light-to-dark cyan at 135 degrees, the send
  // action runs accent-to-cyan. Surfaces fall off vertically.
  static const LinearGradient primaryFill = LinearGradient(
    begin: Alignment.topLeft,
    end: Alignment.bottomRight,
    colors: [brandSoft, brand, Color(0xFF1F9FE8)],
    stops: [0, 0.55, 1],
  );
  static const LinearGradient sendFill = LinearGradient(
    begin: Alignment.topLeft,
    end: Alignment.bottomRight,
    colors: [accent, Color(0xFF1F9FE8)],
  );
  static const LinearGradient surfaceFill = LinearGradient(
    begin: Alignment.topCenter,
    end: Alignment.bottomCenter,
    colors: [surfaceHi, surface],
  );
}

/// Corner radii. One scale for the whole app: cards, inputs and the composer,
/// buttons, pills, and sheets.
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

/// The app theme. Screens must not define their own ThemeData or palette.
ThemeData zmTheme() {
  const scheme = ColorScheme.dark(
    primary: ZmColors.brand,
    onPrimary: ZmColors.onBrand,
    secondary: ZmColors.brandSoft,
    onSecondary: ZmColors.onBrand,
    surface: ZmColors.surface,
    onSurface: ZmColors.text,
    error: ZmColors.fail,
    onError: ZmColors.onBrand,
  );
  return ThemeData(
    brightness: Brightness.dark,
    useMaterial3: true,
    fontFamily: 'Roboto',
    colorScheme: scheme,
    // The space backdrop below paints the background, so the scaffold itself
    // stays transparent.
    scaffoldBackgroundColor: Colors.transparent,
    textTheme: const TextTheme(
      displaySmall: TextStyle(fontSize: ZmType.display, fontWeight: FontWeight.w800, height: 1.25, color: ZmColors.text),
      titleMedium: TextStyle(fontSize: ZmType.title, fontWeight: FontWeight.w700, height: 1.3, color: ZmColors.text),
      bodyLarge: TextStyle(fontSize: ZmType.body, height: 1.45, color: ZmColors.text),
      bodyMedium: TextStyle(fontSize: ZmType.body, height: 1.45, color: ZmColors.text),
      bodySmall: TextStyle(fontSize: ZmType.meta, height: 1.4, color: ZmColors.muted),
      labelLarge: TextStyle(fontSize: ZmType.meta, fontWeight: FontWeight.w600, color: ZmColors.text),
      labelSmall: TextStyle(fontSize: ZmType.micro, letterSpacing: 1.2, color: ZmColors.label),
    ),
    appBarTheme: const AppBarTheme(
      backgroundColor: Colors.transparent,
      foregroundColor: ZmColors.text,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      scrolledUnderElevation: 0,
    ),
    cardTheme: CardThemeData(
      color: ZmColors.surface,
      elevation: 0,
      surfaceTintColor: Colors.transparent,
      shadowColor: Colors.black,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(ZmRadius.card),
        side: const BorderSide(color: ZmColors.hairline),
      ),
    ),
    dividerTheme: const DividerThemeData(color: ZmColors.hairline, thickness: 1),
    progressIndicatorTheme: const ProgressIndicatorThemeData(color: ZmColors.brand),
    snackBarTheme: const SnackBarThemeData(
      backgroundColor: ZmColors.surfaceHi,
      contentTextStyle: TextStyle(color: ZmColors.text, fontSize: ZmType.body),
      actionTextColor: ZmColors.brandSoft,
      behavior: SnackBarBehavior.floating,
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: ZmColors.surface,
      hintStyle: const TextStyle(color: ZmColors.hint, fontSize: ZmType.body),
      contentPadding: const EdgeInsets.symmetric(horizontal: 18, vertical: 14),
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(ZmRadius.field),
        borderSide: const BorderSide(color: ZmColors.hairline),
      ),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(ZmRadius.field),
        borderSide: const BorderSide(color: ZmColors.hairline),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(ZmRadius.field),
        borderSide: const BorderSide(color: ZmColors.brand),
      ),
    ),
  );
}

/// The space backdrop: the cyan halo, the violet nebula and the low cyan wash
/// over the base colour, under a top-to-bottom veil. Wrapped around every route
/// by MaterialApp.builder, so it paints behind the UI and never affects layout.
///
/// One glowing element per screen is the rule; this backdrop is the screen's
/// glow, so nothing else in the body may add a second one.
Widget zmBackdrop(BuildContext context, Widget? child) => Stack(
  fit: StackFit.expand,
  children: [
    const DecoratedBox(decoration: BoxDecoration(color: ZmColors.base)),
    // The veil: lighter at the top, sinking to the base at the bottom.
    const DecoratedBox(
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [Color(0xFF071019), Color(0xFF040A12), Color(0xFF03070D)],
          stops: [0, 0.42, 1],
        ),
      ),
    ),
    LayoutBuilder(
      builder: (context, box) {
        final w = box.maxWidth.isFinite ? box.maxWidth : 400.0;
        final h = box.maxHeight.isFinite ? box.maxHeight : 800.0;
        return Stack(
          children: [
            // Cyan halo, top right.
            Positioned(
              left: w * 0.88 - 380,
              top: h * -0.12 - 310,
              width: 760,
              height: 620,
              child: const DecoratedBox(
                decoration: BoxDecoration(
                  gradient: RadialGradient(
                    colors: [Color(0x2B00E5FF), Color(0x0000E5FF)],
                    stops: [0, 0.62],
                  ),
                ),
              ),
            ),
            // Violet nebula, top left.
            Positioned(
              left: w * 0.06 - 350,
              top: h * -0.06 - 280,
              width: 700,
              height: 560,
              child: const DecoratedBox(
                decoration: BoxDecoration(
                  gradient: RadialGradient(
                    colors: [Color(0x335A2896), Color(0x005A2896)],
                    stops: [0, 0.58],
                  ),
                ),
              ),
            ),
            // Low cyan wash behind the composer.
            Positioned(
              left: w * 0.5 - 450,
              top: h * 1.18 - 350,
              width: 900,
              height: 700,
              child: const DecoratedBox(
                decoration: BoxDecoration(
                  gradient: RadialGradient(
                    colors: [Color(0x1235C8FF), Color(0x0035C8FF)],
                    stops: [0, 0.60],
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
