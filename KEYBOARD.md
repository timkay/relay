# Relay keyboard shortcuts

**Use the shortcuts of the computer being controlled.** From a Mac, press **Control+C** to copy in an Ubuntu or Windows application. From Ubuntu or Windows, press **Win+C** to copy on a Mac.

**Return to the local desktop** with **Ctrl+Shift+Esc** (⌃⇧Esc on Mac). In workspace mode, this returns to workspace 1. In a cropped view, it closes the crop.

In a windowed **Native RDP** session from a Mac to a Unix desktop, you can
use Caps Lock as Control if you already remapped it in macOS. Ordinary Caps
Lock still works. Relay sends Control for a shortcut even when WebKit reports
it only as a modifier on the letter. Command still sends Super.

## Copy and paste

Find the destination in the first column. The other columns show the keys to press on the keyboard in front of you.

| Where you’re working | On a Mac keyboard | On a Windows or Linux PC keyboard |
|---|---|---|
| Ubuntu or Windows application | ⌃C / ⌃V | Ctrl+C / Ctrl+V |
| GNOME Terminal, Ptyxis or Windows Terminal | ⌃⇧C / ⌃⇧V | Ctrl+Shift+C / Ctrl+Shift+V |
| Mac application, including Terminal | ⌘C / ⌘V | Win+C / Win+V |

**In a terminal, Ctrl+C usually interrupts the running command.** Select text before copying. When using SSH, use the copy and paste shortcuts of the terminal displaying the session, even if the shell runs on another computer.

To copy between computers, enable **Settings → Relay → Share clipboard**. Copy on the source computer, switch to the destination, then use its paste shortcut. For example, copy on a Mac with **⌘C**, enter the Ubuntu remote, and paste into GNOME Terminal with **⌃⇧V**.

## Modifier keys

| Mac | Linux | Windows |
|---|---|---|
| ⌘ Command | Super | Windows (Win) |
| ⌃ Control | Ctrl | Ctrl |
| ⌥ Option | Alt | Alt |
| ⇧ Shift | Shift | Shift |

Read across in either direction. On most PC keyboards, **Super** is the key with the Windows logo. Relay preserves the distinction between Command and Control. It does not switch mappings when a terminal gains focus.

## From a Mac to Linux or Windows

| Task | Press on the Mac |
|---|---|
| Cut, undo, select all, save, find | ⌃X, ⌃Z, ⌃A, ⌃S, ⌃F |
| Open a browser tab, close it, focus the address bar | ⌃T, ⌃W, ⌃L |
| Open a tab, close it, search in GNOME Terminal or Ptyxis | ⌃⇧T, ⌃⇧W, ⌃⇧F |
| Switch windows on Ubuntu or Windows | ⌥Tab |
| Open the Windows Start menu | ⌘ |
| Use a Super shortcut on Omarchy | Hold ⌘ in place of Super |

In a windowed **Native RDP** session from a Mac to a server reporting Unix or Windows, Relay sends Option+letter as Alt+letter when macOS produces a special character. In Bash or Codex on Ubuntu, **⌥B** moves back one word and **⌥F** moves forward. This mapping leaves Mac-to-Mac screen sharing unchanged.

**Use ⌃L for the browser address bar.** Pressing ⌘L sends Super+L on Ubuntu or Win+L on Windows. Both can lock the remote desktop. GNOME Desktop Sharing disconnects when the screen locks. If Relay reports RDP 0x1 after this shortcut, unlock the Ubuntu desktop before reconnecting.

## From Linux or Windows to a Mac

| Task | Press on the PC |
|---|---|
| Cut, undo, select all, save, find | Win+X, Win+Z, Win+A, Win+S, Win+F |
| Open a browser tab, close it, focus the address bar | Win+T, Win+W, Win+L |
| Switch applications | Win+Tab |
| Move by word in a text field | Alt+Left / Alt+Right |
| Move to the beginning or end of a line in a text field | Win+Left / Win+Right |
| Interrupt a command in Terminal | Ctrl+C |

On an Apple connection, the key display may show **Meta+Left → Mac ⌥Left** when you press **Alt+Left**. Here, Meta is the transmitted name for Option.

**Win+L can lock the local PC** if the local system intercepts it. For the Mac browser’s address bar, click the field if the shortcut is reserved locally.

### Move by word in Mac Terminal

When controlling a Mac from Ubuntu or Windows, **Alt+B** moves back one word and **Alt+F** moves forward in programs that support these shortcuts, including Codex. If Alt+B inserts **∫** or the Mac beeps, check the [Terminal keyboard settings](https://support.apple.com/guide/terminal/trmlkbrd/mac) on the remote Mac.

1. Open **Terminal → Settings → Profiles**.
2. Select the profile used by the terminal window, then open **Keyboard**.
3. Set **Use Option as Meta** to **Both Option keys**. If the setting is a checkbox, enable **Use Option as Meta key**.

To test, type `one two three` at the Codex prompt without submitting it. Press **Alt+B** once. The cursor should move to the start of `three`.

This setting applies to the selected Mac Terminal profile. It has no effect when controlling an Ubuntu terminal from a Mac.

## When a shortcut goes to the wrong place

1. **Check focus.** Click inside a windowed remote or move into an edge remote. Relay releases held keys when the viewer loses focus.
2. **Check what Relay sent.** In **Settings → Relay → Diagnose**, enable **Show sent keys, mouse buttons and remote mapping**. Try a harmless shortcut. The overlay shows what Relay sent. Only the remote application can confirm the result. Turn the overlay off before typing sensitive information or sharing a screen.
3. **If the shortcut stays local**, check the local desktop’s reserved shortcuts. In [workspace mode](apps/relay/WORKSPACES.md), configured workspace shortcuts switch local workspaces. If a local binding conflicts with a remote Omarchy binding, turn off **Use workspaces** to try edge mode. The local OS can still reserve a shortcut.
4. **If the keys arrive but the action differs**, check the remote application’s shortcut settings. For punctuation or unexpected characters, compare the active keyboard layouts on both computers.
5. **If paste works on one computer but not across computers**, check **Share clipboard** and test with plain text in the active remote. Clipboard support varies by connection.

[Relay feature guide](GUIDE.md) · [Workspace controls](apps/relay/WORKSPACES.md) · [Relay overview](README.md)
