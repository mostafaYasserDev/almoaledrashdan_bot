import type { Bot } from "grammy";
import { nextRepeatDue } from "../reminders";
import * as state from "../state";

export function startChannelPostScheduler(bot: Bot): () => void {
  const timer = setInterval(async () => {
    for (const post of state.dueScheduledPosts()) {
      try {
        if (post.media_type === "photo" && post.media_file_id) {
          await bot.api.sendPhoto(post.target_chat_id, post.media_file_id, {
            caption: post.text || undefined,
          });
        } else if (post.media_type === "document" && post.media_file_id) {
          await bot.api.sendDocument(post.target_chat_id, post.media_file_id, {
            caption: post.text || undefined,
          });
        } else {
          await bot.api.sendMessage(post.target_chat_id, post.text);
        }

        if (post.repeat_spec) {
          const nxt = nextRepeatDue(post.repeat_spec);
          if (nxt) state.updateScheduledPostDue(post.id, nxt);
          else state.deleteScheduledPost(post.id);
        } else {
          state.deleteScheduledPost(post.id);
        }
      } catch (e: any) {
        console.error("scheduled post failed:", post.id, e?.message ?? e);
      }
    }
  }, 30_000);

  return () => clearInterval(timer);
}
