import { isAuthorizedCronRequest } from "@/lib/cron-auth"
import { isPostRewardFunded } from "@/lib/payouts"
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { v4 as uuidv4 } from 'uuid'
import {
  sendPostExpiryWarningEmail,
  sendPostExpiredConfirmationEmail,
  sendPostExpiredFixerEmail,
} from '@/lib/transaction-emails'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    // Only Vercel Cron (Bearer CRON_SECRET) or an operator with the secret
    if (!isAuthorizedCronRequest(request)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    // Initialize admin Supabase client (service role)
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
    const supabaseServiceKey = process.env.SUPABASE_SECRET_API_KEY

    if (!supabaseUrl || !supabaseServiceKey) {
      console.error("Supabase configuration missing")
      return NextResponse.json(
        { error: "Database configuration missing" },
        { status: 500 }
      )
    }

    const adminSupabase = createClient(supabaseUrl, supabaseServiceKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    })

    // === Step 1: Send 6-hour warning emails ===
    const sixHoursFromNow = new Date(Date.now() + 6 * 3600_000).toISOString()
    const now = new Date().toISOString()

    const { data: warningPosts } = await adminSupabase
      .from('posts')
      .select('id, title, user_id, expires_at')
      .not('expires_at', 'is', null)
      .lte('expires_at', sixHoursFromNow)
      .gt('expires_at', now)
      .is('expiry_warning_sent_at', null)
      .is('deleted_at', null)
      .not('user_id', 'is', null)

    for (const post of warningPosts ?? []) {
      const { data: profile } = await adminSupabase
        .from('profiles')
        .select('email, name')
        .eq('id', post.user_id)
        .single()

      if (profile?.email && !profile.email.includes('@ganamos.app')) {
        await sendPostExpiryWarningEmail({
          toEmail: profile.email,
          userName: profile.name || 'User',
          postTitle: post.title,
          expiresAt: new Date(post.expires_at!),
          postId: post.id,
        }).catch(err => {
          console.error(`Warning email failed for post ${post.id}:`, err)
        })
      }

      await adminSupabase
        .from('posts')
        .update({ expiry_warning_sent_at: new Date().toISOString() })
        .eq('id', post.id)
    }

    // === Step 2: Expire posts ===
    const { data: expiredPosts } = await adminSupabase
      .from('posts')
      .select('id, user_id, title, reward, assigned_to')
      .not('expires_at', 'is', null)
      .lte('expires_at', now)
      .is('deleted_at', null)
      .eq('fixed', false)
      .eq('under_review', false)

    for (const post of expiredPosts ?? []) {
      const nowIso = new Date().toISOString()

      // Soft-delete the post atomically: only the run that actually expires
      // it continues (no double refund from overlapping runs or a concurrent
      // owner delete).
      const { data: expiredRows } = await adminSupabase
        .from('posts')
        .update({ deleted_at: nowIso })
        .eq('id', post.id)
        .is('deleted_at', null)
        .eq('fixed', false)
        .eq('under_review', false)
        .is('reward_paid_at', null)
        .is('anonymous_reward_paid_at', null)
        .is('anonymous_reward_payment_lock', null)
        .select('id')
      if (!expiredRows?.length) continue


      // Refund sats if post has a reward and an authenticated user
      // Only refund rewards that were actually funded
      if (
        post.user_id &&
        post.reward &&
        post.reward > 0 &&
        (await isPostRewardFunded(adminSupabase as any, { id: post.id }))
      ) {
        const { error: refundError } = await adminSupabase.rpc('refund_post_reward', {
          p_post_id: post.id,
          p_memo: `Refund for expired post: ${post.title || 'Issue'}`,
        })
        const { data: profile } = await adminSupabase
          .from('profiles')
          .select('email, name')
          .eq('id', post.user_id)
          .single()

        if (refundError) {
          // Undo the expiry so the next run retries (the refund is once-only)
          console.error(`Refund failed for expired post ${post.id}; restoring it for retry:`, refundError)
          await adminSupabase
            .from('posts')
            .update({ deleted_at: null })
            .eq('id', post.id)
            .eq('deleted_at', nowIso)
            .is('reward_refunded_at', null)
          continue
        } else if (profile) {
          // Send confirmation email
          if (profile.email && !profile.email.includes('@ganamos.app')) {
            await sendPostExpiredConfirmationEmail({
              toEmail: profile.email,
              userName: profile.name || 'User',
              postTitle: post.title,
              refundAmountSats: post.reward,
              postId: post.id,
            }).catch(err => {
              console.error(`Confirmation email failed for post ${post.id}:`, err)
            })
          }
        }
      }

      // Log activity
      await adminSupabase.from('activities').insert({
        id: uuidv4(),
        user_id: post.user_id,
        type: 'post_expired',
        related_id: post.id,
        related_table: 'posts',
        timestamp: nowIso,
        metadata: {
          title: post.title || 'Expired post',
          reward: post.reward || 0,
        },
      })

      // Tell everyone it was sent to (post_assignees, and the legacy
      // assigned_to), then clear assigned_to. The post_assignees rows stay:
      // they keep the expired job private.
      const { data: assigneeRows } = await adminSupabase
        .from('post_assignees')
        .select('user_id')
        .eq('post_id', post.id)
      const assigneeIds = [
        ...new Set([post.assigned_to, ...(assigneeRows ?? []).map((r: { user_id: string }) => r.user_id)].filter(Boolean)),
      ] as string[]

      if (assigneeIds.length > 0) {
        const { data: fixers } = await adminSupabase
          .from('profiles')
          .select('id, email, name')
          .in('id', assigneeIds)

        for (const fixer of fixers ?? []) {
          if (!fixer?.email || fixer.email.includes('@ganamos.app')) continue
          await sendPostExpiredFixerEmail({
            toEmail: fixer.email,
            fixerName: fixer.name || 'User',
            postTitle: post.title,
            postId: post.id,
          }).catch(err => {
            console.error(`Fixer email failed for post ${post.id}:`, err)
          })
        }
      }

      if (post.assigned_to) {
        await adminSupabase
          .from('posts')
          .update({ assigned_to: null })
          .eq('id', post.id)
      }
    }

    // === Step 3: Log skipped under_review posts ===
    const { data: skippedPosts } = await adminSupabase
      .from('posts')
      .select('id')
      .not('expires_at', 'is', null)
      .lte('expires_at', now)
      .is('deleted_at', null)
      .eq('under_review', true)

    if (skippedPosts?.length) {
      console.log(
        `Skipped ${skippedPosts.length} posts under review — will re-evaluate next run`
      )
    }

    return NextResponse.json({
      success: true,
      warned: warningPosts?.length ?? 0,
      expired: expiredPosts?.length ?? 0,
      skipped: skippedPosts?.length ?? 0,
    })
  } catch (error) {
    console.error('Error in expire-posts cron job:', error)
    return NextResponse.json(
      {
        error: 'Failed to expire posts',
        details: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 500 }
    )
  }
}
