// Native messaging host of the TRINITX extension: opens a chat in Arkadia for
// the x-open-in-claude module (the Claude button on a tweet) and the
// cockpit-send-to-claude module (the prompt of the Cockpit's home).
//
// Protocol (Chrome native messaging): one request per launch, a 4-byte length
// then UTF-8 JSON, one of two requests.
//
// A tweet: { "tweetId": "<digits>", "prompt": "<text>", "data": "<json
// text>" }. The host writes data to %LOCALAPPDATA%\TRINITX\tweets\<tweetId>\
// tweet.json, the prompt to prompt.txt next to it (placeholders {{DIR}}: that
// folder, {{REPO}}: the extension's folder, {{DESKTOP}}: Windows' Desktop),
// then runs the open Arkadia with
// `--chat-add --path <Desktop>\Claude Desktop --prompt-file <prompt.txt>`:
// Arkadia's single-instance plugin hands the action to the running window,
// which opens the chat behind, in the Claude Desktop project.
//
// The Cockpit: { "project": "cockpit", "prompt": "<text>" }. The prompt goes
// as is to %LOCALAPPDATA%\TRINITX\cockpit\<stamp>.txt, and the chat opens in
// the Cockpit project.
//
// Replies { "ok": true } or { "ok": false, "error": "<code>" } with code
// arkadia-off (no Arkadia running), bad-request, or a message.
// Built and registered by install.ps1.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

static class ArkadiaChatHost
{
    // A tweet bundle (tweet, thread, 20 replies) is a few hundred KB at most.
    const int MaxMessageBytes = 16 * 1024 * 1024;
    // A tweet's folder holds its downloaded videos (up to 2 GB each): kept a
    // week for a follow-up question in the chat, then removed.
    static readonly TimeSpan KeepTweetFolder = TimeSpan.FromDays(7);
    // Arkadia reads the Cockpit's prompt after this process has exited.
    static readonly TimeSpan KeepCockpitPrompt = TimeSpan.FromDays(1);

    static int Main()
    {
        Stream input = Console.OpenStandardInput();
        Stream output = Console.OpenStandardOutput();
        string request = ReadMessage(input);
        if (request == null) return 1;
        string reply;
        try
        {
            reply = Handle(request);
        }
        catch (Exception e)
        {
            reply = Error(e.Message);
        }
        WriteMessage(output, reply);
        return 0;
    }

    static string Handle(string request)
    {
        var serializer = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        var message = serializer.DeserializeObject(request) as Dictionary<string, object>;
        if (message == null) return Error("bad-request");
        if (message.ContainsKey("project")) return HandleCockpit(message);
        string tweetId = message.ContainsKey("tweetId") ? message["tweetId"] as string : null;
        string prompt = message.ContainsKey("prompt") ? message["prompt"] as string : null;
        string data = message.ContainsKey("data") ? message["data"] as string : null;
        // The id names a folder: digits only, never a path.
        if (tweetId == null || !Regex.IsMatch(tweetId, "^[0-9]{1,25}$")) return Error("bad-request");
        if (string.IsNullOrWhiteSpace(prompt) || data == null) return Error("bad-request");

        string arkadia = FindArkadia();
        if (arkadia == null) return Error("arkadia-off");

        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        string tweets = Path.Combine(local, "TRINITX", "tweets");
        PruneOldFolders(tweets);
        string dir = Path.Combine(tweets, tweetId);
        Directory.CreateDirectory(dir);
        string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
        // The repo root: this exe lives in <repo>\native-host\.
        string repo = Path.GetDirectoryName(Path.GetDirectoryName(Process.GetCurrentProcess().MainModule.FileName));
        var utf8 = new UTF8Encoding(false);
        File.WriteAllText(Path.Combine(dir, "tweet.json"), data, utf8);
        string promptFile = Path.Combine(dir, "prompt.txt");
        File.WriteAllText(
            promptFile,
            prompt.Replace("{{DIR}}", dir).Replace("{{REPO}}", repo).Replace("{{DESKTOP}}", desktop),
            utf8);

        OpenChat(arkadia, Path.Combine(desktop, "Claude Desktop"), promptFile);
        return "{\"ok\":true}";
    }

    // The project is a name checked here, never a path from the page.
    static string HandleCockpit(Dictionary<string, object> message)
    {
        string prompt = message.ContainsKey("prompt") ? message["prompt"] as string : null;
        if (message["project"] as string != "cockpit" || string.IsNullOrWhiteSpace(prompt)) return Error("bad-request");

        string arkadia = FindArkadia();
        if (arkadia == null) return Error("arkadia-off");

        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        string dir = Path.Combine(local, "TRINITX", "cockpit");
        Directory.CreateDirectory(dir);
        PruneCockpitPrompts(dir);
        // One file per click: a second one never rewrites a prompt not read yet.
        string promptFile = Path.Combine(dir, DateTime.UtcNow.ToString("yyyyMMdd-HHmmss-fffffff") + ".txt");
        File.WriteAllText(promptFile, prompt, new UTF8Encoding(false));

        string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
        OpenChat(arkadia, Path.Combine(desktop, "Claude Desktop", "Cockpit"), promptFile);
        return "{\"ok\":true}";
    }

    static void OpenChat(string arkadia, string project, string promptFile)
    {
        var start = new ProcessStartInfo(arkadia)
        {
            // Paths without quotes nor trailing backslash: plain quoting is enough.
            Arguments = "--chat-add --path \"" + project + "\" --prompt-file \"" + promptFile + "\"",
            UseShellExecute = false,
            CreateNoWindow = true,
        };
        using (Process.Start(start)) { }
    }

    // The daily Arkadia (process "arkadia"). Arkadia Lab (its own checkout,
    // Arkadia-lab, and its own single-instance lock) would open the chat in
    // the Lab; a `tauri dev` build (target\debug) has no hand-off at all and a
    // second launch would start a whole new instance. Both are skipped.
    static string FindArkadia()
    {
        foreach (Process p in Process.GetProcessesByName("arkadia"))
        {
            try
            {
                string path = p.MainModule.FileName;
                string lower = path.ToLowerInvariant();
                if (lower.Contains("\\target\\debug\\") || lower.Contains("arkadia-lab")) continue;
                if (File.Exists(path)) return path;
            }
            catch (Exception)
            {
                // Process gone or not readable: try the next one.
            }
        }
        return null;
    }

    // Only the folders this host made (named by a tweet id) older than a week.
    static void PruneOldFolders(string tweets)
    {
        if (!Directory.Exists(tweets)) return;
        foreach (string folder in Directory.GetDirectories(tweets))
        {
            if (!Regex.IsMatch(Path.GetFileName(folder), "^[0-9]{1,25}$")) continue;
            try
            {
                if (DateTime.Now - Directory.GetLastWriteTime(folder) > KeepTweetFolder)
                    Directory.Delete(folder, true);
            }
            catch (Exception)
            {
                // A file still open (a video being read): next time.
            }
        }
    }

    // Only the prompts this host wrote (named by their stamp).
    static void PruneCockpitPrompts(string dir)
    {
        foreach (string file in Directory.GetFiles(dir, "*.txt"))
        {
            if (!Regex.IsMatch(Path.GetFileName(file), "^[0-9]{8}-[0-9]{6}-[0-9]{7}\\.txt$")) continue;
            try
            {
                if (DateTime.UtcNow - File.GetLastWriteTimeUtc(file) > KeepCockpitPrompt) File.Delete(file);
            }
            catch (Exception)
            {
                // Still open: next time.
            }
        }
    }

    static string Error(string code)
    {
        return "{\"ok\":false,\"error\":" + new JavaScriptSerializer().Serialize(code) + "}";
    }

    static string ReadMessage(Stream input)
    {
        byte[] header = ReadExactly(input, 4);
        if (header == null) return null;
        int length = BitConverter.ToInt32(header, 0);
        if (length <= 0 || length > MaxMessageBytes) return null;
        byte[] body = ReadExactly(input, length);
        return body == null ? null : Encoding.UTF8.GetString(body);
    }

    static byte[] ReadExactly(Stream input, int count)
    {
        byte[] buffer = new byte[count];
        int read = 0;
        while (read < count)
        {
            int n = input.Read(buffer, read, count - read);
            if (n <= 0) return null;
            read += n;
        }
        return buffer;
    }

    static void WriteMessage(Stream output, string json)
    {
        byte[] body = Encoding.UTF8.GetBytes(json);
        output.Write(BitConverter.GetBytes(body.Length), 0, 4);
        output.Write(body, 0, body.Length);
        output.Flush();
    }
}
