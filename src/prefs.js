/* prefs.js
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 2 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import Gio from 'gi://Gio';
import Gdk from 'gi://Gdk';
import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import { PACKAGE_VERSION } from 'resource:///org/gnome/Shell/Extensions/js/misc/config.js';

export default class extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        this.initTranslations();
        const _ = str => this.gettext(str);

        const DONATION_URL = 'https://ko-fi.com/vanceral';
        const ORIGINAL_PROJECT_URL = 'https://github.com/amarullz/windowgestures';
        const GNU_SOFTWARE = '<span size="small">' +
            _('This program comes with absolutely no warranty.\n' +
                'See the <a href="https://gnu.org/licenses/old-licenses/gpl-2.0.html">' +
                'GNU General Public License, version 2 or later</a> for details.') +
            '</span>';
        let isSwap = this.getSettings().get_boolean('three-finger');

        // Support
        const support = new Adw.PreferencesGroup({
            title: _("A way to say thanks")
        });
        const supportRow = new Adw.ActionRow({
            title: _("Say thanks with Ko-fi"),
            subtitle: _("The GNOME 51 port took a lot of time, research, and debugging. If it has been useful to you, a small Ko-fi tip is a lovely way to say thanks."),
            activatable: Boolean(DONATION_URL),
        });
        supportRow.add_prefix(new Gtk.Image({
            file: this.dir.get_child('donation-qr.svg').get_path(),
            pixel_size: 112,
            tooltip_text: _('QR code for ko-fi.com/vanceral'),
        }));
        if (DONATION_URL) {
            supportRow.add_suffix(new Gtk.Image({
                icon_name: 'adw-external-link-symbolic',
                valign: Gtk.Align.CENTER,
            }));
            supportRow.connect('activated', () => {
                Gtk.show_uri(window, DONATION_URL, Gdk.CURRENT_TIME);
            });
        }
        support.add(supportRow);

        // Workspace guidance
        const workspaceSetup = new Adw.PreferencesGroup({
            title: _("Recommended workspace setup")
        });
        workspaceSetup.add(new Adw.ActionRow({
            title: _("Use a fixed number of workspaces"),
            subtitle: _("In GNOME Settings → Multitasking → Workspaces, choose Fixed Number of Workspaces. " +
                "Eight workspaces are recommended. Dynamic workspaces can remove empty destinations and " +
                "make window moves feel less predictable.")
        }));

        // Gesture Settings
        const gestures = new Adw.PreferencesGroup({ title: _("Gestures") });
        this._createSwitch(
            gestures, "three-finger",
            _("Switch 3 and 4 fingers"),
            ""
        );
        this._createSwitch(
            gestures, "use-active-window",
            _("Use active window"),
            _("If true, gesture will control active window rather than window on current pointer. This will disable resize function")
        );

        this._createSwitch(
            gestures, "taphold-move",
            _("Tap and hold to move/resize window"),
            _("Trigger move window by tap and hold rather than by swipe down")
        );


        // Function Settings
        const fn = new Adw.PreferencesGroup({ title: _("Active Functions") });
        this._createSwitch(
            fn, "pinch-enable",
            _("Enable pinch gestures"),
            ""
        );
        this._createSwitch(
            fn, "fn-resize",
            _("Enable resize window"),
            ""
        );
        this._createSwitch(
            fn, "fn-move",
            _("Enable move window"),
            ""
        );
        this._createSwitch(
            fn, "fn-fullscreen",
            _("Enable fullscreen"),
            ""
        );
        this._createSwitch(
            fn, "fn-maximized-snap",
            _("Enable maximized window snap"),
            ""
        );
        this._createSwitch(
            fn, "fn-move-snap",
            _("Enable move window snap"),
            ""
        );

        // Actions
        const action_list = [
            _("Disable"),
            _("Minimize window"),      // 1
            _("Close window"),         // 2
            _("Show desktop"),         // 3

            _("Next window"),          // 4
            _("Previous window"),      // 5

            _("Send window left"),     // 6
            _("Send window right"),    // 7

            _("Back"),                 // 8
            _("Forward"),              // 9
            _("Brightness up"),        // 10
            _("Brightness down"),      // 11
            _("Volume up"),            // 12
            _("Volume down"),          // 13
            _("Mute"),                 // 14
            _("Media play"),           // 15
            _("Media next"),           // 16
            _("Media previous"),       // 17

            _("Alt+Tab switch"),       // 18
            _("Overview"),             // 19
            _("Application Grid"),     // 20
            _("Quick settings"),       // 21
            _("Notification"),         // 22
            _("Run (Alt+F2)"),         // 23

        ];

        const act1 = new Adw.PreferencesGroup({
            title: _("%s Fingers Actions").replace('%s', isSwap ? "3" : "4")
        });
        this._createCombo(act1, "swipe4-left",
            _("Swipe left"), "", action_list);
        this._createCombo(act1, "swipe4-right",
            _("Swipe right"), "", action_list);
        this._createCombo(act1, "swipe4-updown",
            _("Swipe down"),
            _("Swipe up > down if Tap and hold to move/resize window disabled"),
            action_list);

        const act2 = new Adw.PreferencesGroup({
            title: _("%s Fingers Actions").replace('%s', isSwap ? "4" : "3")
        });
        this._createCombo(act2, "swipe3-down",
            _("Swipe down"), "", action_list);
        this._createCombo(act2, "swipe3-left",
            _("Swipe down > left"), "", action_list);
        this._createCombo(act2, "swipe3-right",
            _("Swipe down > right"), "", action_list);
        this._createCombo(act2, "swipe3-downup",
            _("Swipe down > up"), "", action_list);

        const act3 = new Adw.PreferencesGroup({ title: _("Pinch Actions") });
        this._createCombo(act3, "pinch3-in",
            _("Pinch-in 3 fingers"), "", action_list);
        this._createCombo(act3, "pinch3-out",
            _("Pinch-out 3 fingers"), "", action_list);
        this._createCombo(act3, "pinch4-in",
            _("Pinch-in 4 fingers"), "", action_list);
        this._createCombo(act3, "pinch4-out",
            _("Pinch-out 4 fingers"), "", action_list);


        // Function Settings
        const ui = new Adw.PreferencesGroup({ title: _("User Interface") });
        this._createCombo(ui, "ui-theme",
            _("UI color scheme"), "", [
            _("Follow system"), _("Light"), _("Dark")
        ]);
        this._createCombo(ui, "winswitch-position",
            _("Window switch ui position"), "", [
            _("Top"), _("Center"), _("Bottom")
        ]);


        // Tweaks Settings
        const tweaks = new Adw.PreferencesGroup({ title: _("Tweaks") });
        this._createSpin(tweaks, "edge-size",
            _("Resize edge size"),
            _("Number of pixel from window egdes to determine resize action"),
            16, 96, 4);
        this._createSpin(tweaks, "top-edge-size",
            _("Title edge size"),
            _("Number of pixel from top of window to determine move action"),
            16, 96, 4);
        this._createSpin(tweaks, "gesture-threshold",
            _("Gesture threshold"),
            "",
            16, 64, 4);
        this._createSpin(tweaks, "gesture-cancel-threshold",
            _("Gesture cancel threshold"),
            "",
            4, 32, 1);
        this._createSpin(tweaks, "gesture-acceleration",
            _("Gesture acceleration"),
            "",
            10, 25, 1);
        this._createSpin(tweaks, "pinch-in-scale",
            _("Pinch in scale target"),
            "",
            30, 80, 5);
        this._createSpin(tweaks, "pinch-out-scale",
            _("Pinch out scale target"),
            "",
            120, 200, 5);


        // About
        const about = new Adw.PreferencesGroup({ title: _("About") });
        const aboutVersion = new Adw.ActionRow({
            title: _('Window Gestures Revived Version'),
        });
        aboutVersion.add_suffix(new Gtk.Label({
            label: this.metadata.version.toString(),
            css_classes: ['dim-label'],
        }));
        about.add(aboutVersion);

        const gnomeVersion = new Adw.ActionRow({
            title: _('Gnome Version'),
        });
        gnomeVersion.add_suffix(new Gtk.Label({
            label: PACKAGE_VERSION,
            css_classes: ['dim-label'],
        }));
        about.add(gnomeVersion);

        const githubRow = this._createLinkRow(window, _('Window Gestures Revived on GitHub'), this.metadata.url);
        about.add(githubRow);
        about.add(this._createLinkRow(
            window, _('Original Window Gestures project'), ORIGINAL_PROJECT_URL
        ));
        const aboutSupportRow = new Adw.ActionRow({
            title: _('Say thanks via Ko-fi'),
            subtitle: _('The port took a lot of work. If you have found it useful, a small tip is appreciated.'),
            activatable: Boolean(DONATION_URL),
        });
        if (DONATION_URL) {
            aboutSupportRow.add_suffix(new Gtk.Image({
                icon_name: 'adw-external-link-symbolic',
                valign: Gtk.Align.CENTER,
            }));
            aboutSupportRow.connect('activated', () => {
                Gtk.show_uri(window, DONATION_URL, Gdk.CURRENT_TIME);
            });
        }
        about.add(aboutSupportRow);

        // GNU
        const gnuSoftwareGroup = new Adw.PreferencesGroup();
        const gnuSofwareLabel = new Gtk.Label({
            label: GNU_SOFTWARE,
            use_markup: true,
            justify: Gtk.Justification.CENTER,
        });
        const gnuSofwareLabelBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            valign: Gtk.Align.END,
            vexpand: true,
        });
        gnuSofwareLabelBox.append(gnuSofwareLabel);
        gnuSoftwareGroup.add(gnuSofwareLabelBox);

        const page = new Adw.PreferencesPage();
        page.add(support);
        page.add(workspaceSetup);
        page.add(gestures);
        page.add(act1);
        page.add(act2);
        page.add(act3);
        page.add(fn);
        page.add(ui);
        page.add(tweaks);
        page.add(about);
        page.add(gnuSoftwareGroup);
        window.add(page);
    }

    /* Create Switch Config */
    _createSwitch(parent, bind, title, subtitle) {
        const el = new Adw.SwitchRow({
            title: title,
            subtitle: subtitle
        });
        parent.add(el);
        this.getSettings().bind(
            bind, el, 'active', Gio.SettingsBindFlags.DEFAULT);
    }

    /* Create Switch Config */
    _createSpin(parent, bind, title, subtitle, min, max, inc) {
        const el = new Adw.SpinRow({
            title: title,
            subtitle: subtitle,
            adjustment: new Gtk.Adjustment({
                lower: min,
                upper: max,
                step_increment: inc
            })
        });
        parent.add(el);
        this.getSettings().bind(
            bind, el, 'value', Gio.SettingsBindFlags.DEFAULT);
    }

    /* Create Combo Row */
    _createCombo(parent, bind, title, subtitle, items) {
        const itemStr = new Gtk.StringList();
        for (var i = 0; i < items.length; i++) {
            itemStr.append(items[i]);
        }
        const comboRow = new Adw.ComboRow({
            title: title,
            subtitle: subtitle,
            model: itemStr,
            selected: this.getSettings().get_int(bind),
        });
        comboRow.connect('notify::selected', widget => {
            this.getSettings().set_int(bind, widget.selected);
        });
        parent.add(comboRow);
    }

    /* Create Link */
    _createLinkRow(window, title_row, uri) {
        const image = new Gtk.Image({
            icon_name: 'adw-external-link-symbolic',
            valign: Gtk.Align.CENTER,
        });
        const linkRow = new Adw.ActionRow({
            title: title_row,
            activatable: true,
        });
        linkRow.connect('activated', () => {
            Gtk.show_uri(window, uri, Gdk.CURRENT_TIME);
        });
        linkRow.add_suffix(image);
        return linkRow;
    }
}
