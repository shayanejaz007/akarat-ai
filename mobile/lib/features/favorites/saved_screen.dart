import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../app/localization/l10n.dart';
import '../../app/router/routes.dart';
import '../../app/theme/tokens.dart';
import '../../core/utils/formatters.dart';
import '../../core/widgets/buttons.dart';
import '../../core/widgets/layout.dart';
import '../../core/widgets/motion.dart';
import '../../core/widgets/segmented_pill.dart';
import '../../core/widgets/skeleton.dart';
import '../../core/widgets/state_views.dart';
import '../../shared/models/account_models.dart';
import '../../shared/models/listing.dart';
import '../../shared/repositories/account_repositories.dart';
import '../../shared/services/supabase_providers.dart';
import '../../shared/widgets/property_card.dart';
import '../ai_search/domain/portal_links.dart';
import '../ai_search/presentation/ai_search_controller.dart';
import '../ai_search/presentation/constraint_chips.dart';
import '../property_details/property_details_screen.dart';
import '../saved_searches/saved_searches_providers.dart';
import 'compare_screen.dart';
import 'favorites_controller.dart';

enum _Tab { properties, searches }

class SavedScreen extends ConsumerStatefulWidget {
  const SavedScreen({super.key, this.initialTab, this.tabToken});
  final String? initialTab;

  /// Changes with every link that names a tab, so following "Saved searches"
  /// from Profile switches tabs even when Saved is already open on the other.
  final String? tabToken;

  @override
  ConsumerState<SavedScreen> createState() => _SavedScreenState();
}

class _SavedScreenState extends ConsumerState<SavedScreen> {
  late _Tab _tab = _fromQuery(widget.initialTab) ?? _Tab.properties;

  /// Ticking homes to compare: on while [_picking], in the order ticked.
  bool _picking = false;
  final List<String> _picked = [];

  void _togglePick(String id) => setState(() {
    if (_picked.contains(id)) {
      _picked.remove(id);
    } else if (_picked.length < compareMax) {
      _picked.add(id);
    }
  });

  void _stopPicking() => setState(() {
    _picking = false;
    _picked.clear();
  });

  void _openCompare(List<Listing> all) {
    final byId = {for (final l in all) l.id: l};
    final homes = [for (final id in _picked) ?byId[id]];
    if (homes.length < 2) return;
    unawaited(Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => CompareScreen(homes: homes))));
  }

  static _Tab? _fromQuery(String? q) => switch (q) {
    'searches' => _Tab.searches,
    'properties' => _Tab.properties,
    _ => null,
  };

  @override
  void didUpdateWidget(SavedScreen old) {
    super.didUpdateWidget(old);
    final asked = _fromQuery(widget.initialTab);
    if (asked != null && (widget.initialTab != old.initialTab || widget.tabToken != old.tabToken)) {
      setState(() => _tab = asked);
    }
  }

  Future<void> _refresh() async {
    if (_tab == _Tab.properties) {
      await ref.read(favoritesProvider.notifier).sync();
      ref.invalidate(favoriteListingsProvider);
    } else {
      ref.invalidate(savedSearchesProvider);
      await ref.read(savedSearchesProvider.future).catchError((Object _) => const <SavedSearch>[]);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    final inset = Layout.inset(context, max: Layout.grid);
    final scaler = MediaQuery.textScalerOf(context).clamp(maxScaleFactor: 1.3);
    final pillHeight = 34 * scaler.scale(1) < 40 ? 40.0 : 34 * scaler.scale(1);
    final ar = context.lang == 'ar';
    final listings = _tab == _Tab.properties
        ? ref.watch(favoriteListingsProvider).value?.listings ?? const <Listing>[]
        : const <Listing>[];
    final n = _picked.where((id) => listings.any((l) => l.id == id)).length;
    return Scaffold(
      floatingActionButton: _picking && _tab == _Tab.properties
          ? FloatingActionButton.extended(
              key: const Key('compare-go'),
              backgroundColor: n >= 2 ? context.colors.forest : context.colors.surfaceRaised,
              foregroundColor: n >= 2 ? context.colors.onForest : context.colors.inkMuted,
              onPressed: n >= 2 ? () => _openCompare(listings) : null,
              icon: const Icon(Icons.compare_arrows_rounded),
              label: Text(
                n < 2
                    ? (ar ? 'اختر ${n == 0 ? 'عقارين' : 'عقاراً آخر'}' : (n == 0 ? 'Pick two homes' : 'Pick one more'))
                    : (ar ? (n == 2 ? 'قارن العقارين' : 'قارن $n عقارات') : 'Compare $n homes'),
              ),
            )
          : null,
      body: RefreshIndicator.adaptive(
        edgeOffset: MediaQuery.paddingOf(context).top + kToolbarHeight + pillHeight + Space.md,
        onRefresh: _refresh,
        child: CustomScrollView(
          slivers: [
            LargeTitleBar(
              title: l.savedTitle,
              contentMax: Layout.grid,
              bottom: PreferredSize(
                preferredSize: Size.fromHeight(pillHeight + Space.md),
                child: Padding(
                  padding: inset.copyWith(bottom: Space.md),
                  child: Align(
                    alignment: AlignmentDirectional.centerStart,
                    child: SegmentedPill<_Tab>(
                      expand: !Layout.isWide(context),
                      value: _tab,
                      onChanged: (t) => setState(() => _tab = t),
                      segments: [
                        PillSegment(value: _Tab.properties, label: l.savedProperties),
                        PillSegment(value: _Tab.searches, label: l.savedSearches),
                      ],
                    ),
                  ),
                ),
              ),
            ),
            ...switch (_tab) {
              _Tab.properties => _savedProperties(context),
              _Tab.searches => _savedSearches(context),
            },
          ],
        ),
      ),
    );
  }

  List<Widget> _savedProperties(BuildContext context) {
    final l = context.l10n;
    final c = context.colors;
    final fav = ref.watch(favoritesProvider);
    final async = ref.watch(favoriteListingsProvider);
    final signedIn = ref.watch(isSignedInProvider);
    final inset = Layout.inset(context, max: Layout.grid);

    final notice = switch (fav.mode) {
      FavoritesMode.device when !signedIn => NoticeLine(icon: Icons.phone_iphone_rounded, text: l.savedDeviceOnly),
      FavoritesMode.deviceFallback => NoticeLine(icon: Icons.cloud_off_outlined, text: l.savedSyncUnavailable),
      _ => null,
    };
    final noticeSliver = notice == null
        ? null
        : SliverPadding(
            padding: Layout.inset(context, max: Layout.grid, top: Space.xs, bottom: Space.md),
            sliver: SliverToBoxAdapter(child: notice),
          );

    if (fav.ids.isEmpty) {
      return [
        ?noticeSliver,
        SliverFillRemaining(
          hasScrollBody: false,
          child: EmptyState(
            icon: Icons.favorite_border_rounded,
            title: l.savedEmptyTitle,
            body: l.savedEmptyBody,
            action: OutlinedButton(onPressed: () => context.go(Routes.explore), child: Text(l.tabExplore)),
          ),
        ),
      ];
    }

    final ar = context.lang == 'ar';
    return async.when(
      skipLoadingOnReload: true,
      data: (data) => [
        ?noticeSliver,
        if (data.listings.length >= 2)
          SliverPadding(
            padding: inset.copyWith(top: 0, bottom: Space.xs),
            sliver: SliverToBoxAdapter(
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      _picking
                          ? (ar ? 'حدّد من 2 إلى $compareMax عقارات' : 'Tick two to $compareMax homes')
                          : (ar ? 'قارن بين عقاراتك جنباً إلى جنب' : 'Compare your homes side by side'),
                      style: context.text.bodySmall?.copyWith(color: c.inkMuted),
                    ),
                  ),
                  TextButton.icon(
                    key: const Key('compare-toggle'),
                    onPressed: _picking ? _stopPicking : () => setState(() => _picking = true),
                    icon: Icon(_picking ? Icons.close_rounded : Icons.compare_arrows_rounded, size: 18),
                    label: Text(_picking ? (ar ? 'إلغاء' : 'Cancel') : (ar ? 'قارن' : 'Compare')),
                  ),
                ],
              ),
            ),
          ),
        SliverPadding(
          padding: inset.copyWith(top: Space.xs),
          sliver: SliverCardList(
            itemCount: data.listings.length,
            itemBuilder: (context, i) {
              final listing = data.listings[i];
              final picked = _picked.contains(listing.id);
              final full = !picked && _picked.length >= compareMax;
              final card = PropertyCard(
                key: ValueKey(listing.id),
                listing: listing,
                heroTag: 'saved-${listing.id}',
                onTap: _picking
                    ? () {
                        if (!full) _togglePick(listing.id);
                      }
                    : () => openProperty(context, listing, hero: 'saved-${listing.id}'),
              );
              return Reveal(
                index: i,
                id: 'saved-${listing.id}',
                child: !_picking
                    ? card
                    : Stack(
                        children: [
                          Opacity(opacity: full ? 0.5 : 1, child: card),
                          // The photo's bottom start corner, which nothing
                          // else uses: the photo sits inside the card's
                          // padding (Space.xs) at 16:10.5.
                          Positioned.fill(
                            child: LayoutBuilder(
                              builder: (context, box) {
                                final photoBottom = Space.xs + (box.maxWidth - 2 * Space.xs) * 10.5 / 16;
                                return Stack(
                                  children: [
                                    PositionedDirectional(
                                      top: photoBottom - Space.sm - 36,
                                      start: Space.xs + Space.sm,
                                      child: Semantics(
                                        checked: picked,
                                        label: ar ? 'أضف إلى المقارنة' : 'Add to comparison',
                                        child: GestureDetector(
                                          key: Key('compare-pick-${listing.id}'),
                                          onTap: full ? null : () => _togglePick(listing.id),
                                          child: AnimatedContainer(
                                            duration: Motion.fast,
                                            width: 36,
                                            height: 36,
                                            decoration: BoxDecoration(
                                              shape: BoxShape.circle,
                                              color: picked ? c.forest : Colors.white.withValues(alpha: 0.94),
                                              border: Border.all(
                                                color: picked ? c.forest : const Color(0xFF8A8A8A),
                                                width: 2,
                                              ),
                                              boxShadow: const [
                                                BoxShadow(
                                                  color: Color(0x33000000),
                                                  blurRadius: 8,
                                                  offset: Offset(0, 2),
                                                ),
                                              ],
                                            ),
                                            child: picked
                                                ? Icon(Icons.check_rounded, size: 18, color: c.onForest)
                                                : null,
                                          ),
                                        ),
                                      ),
                                    ),
                                  ],
                                );
                              },
                            ),
                          ),
                        ],
                      ),
              );
            },
          ),
        ),
        if (data.missing.isNotEmpty)
          SliverPadding(
            padding: Layout.inset(context, max: Layout.grid, top: Space.xl),
            sliver: SliverToBoxAdapter(
              child: GroupedSection(
                children: [
                  for (final id in data.missing)
                    GroupedTile(
                      icon: Icons.hide_image_outlined,
                      title: l.savedListingGone,
                      subtitle: id.substring(0, 8),
                      trailing: IconButton(
                        tooltip: l.a11yUnsave,
                        icon: Icon(Icons.close_rounded, color: c.inkMuted),
                        onPressed: () => unawaited(ref.read(favoritesProvider.notifier).toggle(id)),
                      ),
                    ),
                ],
              ),
            ),
          ),
        SliverToBoxAdapter(child: SizedBox(height: Space.xxl + MediaQuery.paddingOf(context).bottom)),
      ],
      loading: () => [
        SliverPadding(
          padding: inset.copyWith(top: Space.xs, bottom: Space.xxl + MediaQuery.paddingOf(context).bottom),
          sliver: SliverCardList(itemCount: 2, itemBuilder: (_, _) => const PropertyCardSkeleton()),
        ),
      ],
      error: (e, _) => [
        SliverFillRemaining(
          hasScrollBody: false,
          child: ErrorState(error: e, onRetry: () => ref.invalidate(favoriteListingsProvider)),
        ),
      ],
    );
  }

  List<Widget> _savedSearches(BuildContext context) {
    final l = context.l10n;
    if (!ref.watch(isSignedInProvider)) {
      return [
        SliverFillRemaining(
          hasScrollBody: false,
          child: EmptyState(
            icon: Icons.bookmarks_outlined,
            title: l.savedSearchesEmptyTitle,
            body: l.savedSearchesSignIn,
            action: FilledButton(
              onPressed: () => context.push(Routes.withNext(Routes.signIn, '${Routes.saved}?tab=searches')),
              child: Text(l.actionSignIn),
            ),
          ),
        ),
      ];
    }
    final inset = Layout.inset(context, max: Layout.grid);
    return ref
        .watch(savedSearchesProvider)
        .when(
          data: (rows) => rows.isEmpty
              ? [
                  SliverFillRemaining(
                    hasScrollBody: false,
                    child: EmptyState(
                      icon: Icons.bookmarks_outlined,
                      title: l.savedSearchesEmptyTitle,
                      body: l.savedSearchesEmptyBody,
                      action: OutlinedButton(
                        onPressed: () => context.go(Routes.plainSearch),
                        child: Text(l.tabAiSearch),
                      ),
                    ),
                  ),
                ]
              : [
                  SliverPadding(
                    padding: inset.copyWith(top: Space.xs, bottom: Space.xxl + MediaQuery.paddingOf(context).bottom),
                    sliver: SliverCardList(
                      rowGap: Space.sm,
                      columnGap: Space.sm,
                      itemCount: rows.length,
                      itemBuilder: (context, i) => _SavedSearchCard(key: ValueKey(rows[i].id), search: rows[i]),
                    ),
                  ),
                ],
          loading: () => [
            SliverPadding(
              padding: inset.copyWith(top: Space.xs),
              sliver: const SliverToBoxAdapter(
                child: Column(
                  children: [
                    Skeleton(height: 110),
                    SizedBox(height: Space.sm),
                    Skeleton(height: 110),
                  ],
                ),
              ),
            ),
          ],
          error: (e, _) => [
            SliverFillRemaining(
              hasScrollBody: false,
              child: ErrorState(error: e, onRetry: () => ref.invalidate(savedSearchesProvider)),
            ),
          ],
        );
  }
}

/// A saved brief. The whole card runs it again; removing it can be undone.
class _SavedSearchCard extends ConsumerWidget {
  const _SavedSearchCard({super.key, required this.search});
  final SavedSearch search;

  Future<void> _run(BuildContext context, WidgetRef ref) async {
    ref.read(aiSearchProvider.notifier).reset();
    context.go(Routes.plainSearch);
    await ref.read(aiSearchProvider.notifier).setConstraintsFresh(search.constraints, label: search.label);
  }

  Future<void> _delete(BuildContext context, WidgetRef ref) async {
    final l = context.l10n;
    final messenger = ScaffoldMessenger.of(context);
    final failText = context.failureMessage;
    final repo = ref.read(savedSearchesRepositoryProvider);
    // The card is gone by the time Undo is pressed, and its ref with it.
    final container = ProviderScope.containerOf(context, listen: false);
    try {
      await repo.delete(search.id);
      container.invalidate(savedSearchesProvider);
      messenger
        ..hideCurrentSnackBar()
        ..showSnackBar(
          SnackBar(
            content: Text(l.savedSearchDeleted),
            action: SnackBarAction(
              label: l.actionUndo,
              onPressed: () async {
                try {
                  await repo.create(search.label, search.constraints);
                  container.invalidate(savedSearchesProvider);
                } on Object catch (e) {
                  messenger.showSnackBar(SnackBar(content: Text(failText(e))));
                }
              },
            ),
          ),
        );
    } on Object catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(failText(e))));
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = context.l10n;
    final c = context.colors;
    final chips = constraintChips(context, search.constraints);
    final title = search.label.isEmpty ? PortalLinks.describe(search.constraints, context.lang) : search.label;
    return Material(
      color: c.surfaceMuted,
      shape: const RoundedRectangleBorder(borderRadius: Radii.card),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: () => _run(context, ref),
        child: Padding(
          padding: const EdgeInsetsDirectional.fromSTEB(Space.md, Space.sm, Space.xxs, Space.sm),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(
                    child: Padding(
                      padding: const EdgeInsets.only(top: Space.xs),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(title, maxLines: 2, overflow: TextOverflow.ellipsis, style: context.text.titleSmall),
                          const SizedBox(height: Space.hair),
                          Text(Fmt.date(search.createdAt, lang: context.lang), style: context.text.bodySmall),
                        ],
                      ),
                    ),
                  ),
                  IconButton(
                    tooltip: l.actionDelete,
                    onPressed: () => _delete(context, ref),
                    icon: Icon(Icons.delete_outline_rounded, color: c.inkMuted, size: 22),
                  ),
                ],
              ),
              if (chips.isNotEmpty) ...[
                const SizedBox(height: Space.sm),
                Padding(
                  padding: const EdgeInsetsDirectional.only(end: Space.sm),
                  child: Wrap(
                    spacing: 6,
                    runSpacing: 6,
                    children: [for (final ch in chips.take(6)) TagChip(label: ch.label, icon: ch.icon)],
                  ),
                ),
              ],
              const SizedBox(height: Space.xs),
              Row(
                children: [
                  Icon(Icons.search_rounded, size: 18, color: c.emerald),
                  const SizedBox(width: Space.iconGap),
                  Text(l.savedSearchRun, style: context.text.labelLarge?.copyWith(color: c.emerald)),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}
