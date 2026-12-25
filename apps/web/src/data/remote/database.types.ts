export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  public: {
    Tables: {
      bank_deposits: {
        Row: {
          actor_user_id: string
          amount_cents: number
          available_before_cents: number
          banked_on: string | null
          custodian_role: Database["public"]["Enums"]["shop_role"] | null
          custodian_user_id: string | null
          custody_request_id: string | null
          expected_deposit_cents: number
          handed_over_at: string | null
          handed_over_by: string | null
          id: string
          operation_id: string
          petty_cash_target_cents: number
          policy_id: string
          recorded_at: string
          shop_id: string
          shop_session_id: string
          variance_cents: number
        }
        Insert: {
          actor_user_id: string
          amount_cents: number
          available_before_cents: number
          banked_on?: string | null
          custodian_role?: Database["public"]["Enums"]["shop_role"] | null
          custodian_user_id?: string | null
          custody_request_id?: string | null
          expected_deposit_cents: number
          handed_over_at?: string | null
          handed_over_by?: string | null
          id: string
          operation_id: string
          petty_cash_target_cents: number
          policy_id: string
          recorded_at?: string
          shop_id: string
          shop_session_id: string
          variance_cents: number
        }
        Update: {
          actor_user_id?: string
          amount_cents?: number
          available_before_cents?: number
          banked_on?: string | null
          custodian_role?: Database["public"]["Enums"]["shop_role"] | null
          custodian_user_id?: string | null
          custody_request_id?: string | null
          expected_deposit_cents?: number
          handed_over_at?: string | null
          handed_over_by?: string | null
          id?: string
          operation_id?: string
          petty_cash_target_cents?: number
          policy_id?: string
          recorded_at?: string
          shop_id?: string
          shop_session_id?: string
          variance_cents?: number
        }
        Relationships: [
          {
            foreignKeyName: "bank_deposits_custody_request_fk"
            columns: ["shop_id", "custody_request_id"]
            isOneToOne: false
            referencedRelation: "cash_deposit_requests"
            referencedColumns: ["shop_id", "request_id"]
          },
          {
            foreignKeyName: "bank_deposits_shop_id_operation_id_shop_session_id_actor_u_fkey"
            columns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
          },
          {
            foreignKeyName: "bank_deposits_shop_id_policy_id_petty_cash_target_cents_fkey"
            columns: ["shop_id", "policy_id", "petty_cash_target_cents"]
            isOneToOne: false
            referencedRelation: "cash_policies"
            referencedColumns: ["shop_id", "id", "petty_cash_target_cents"]
          },
          {
            foreignKeyName: "bank_deposits_shop_session_id_shop_id_fkey"
            columns: ["shop_session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
        ]
      }
      cash_counts: {
        Row: {
          actor_role: Database["public"]["Enums"]["shop_role"] | null
          actor_user_id: string
          basis_cents: number | null
          basis_source: string
          blind_context_id: string | null
          closing_attempt_seq: number
          closing_state: Database["public"]["Enums"]["shop_session_state"]
          count_regime: number
          counted_cents: number
          device_attested_awaiting_dependencies_count: number | null
          device_attested_leased_count: number | null
          device_attested_local_recovery_count: number | null
          device_attested_needs_attention_count: number | null
          device_attested_queued_count: number | null
          device_attested_rejected_count: number | null
          expected_cents: number | null
          expected_deposit_cents: number | null
          id: string
          known_unresolved_cash_op_count: number
          local_unresolved_physical_count: number | null
          membership_id: string | null
          movement_net_cents: number
          movement_watermark: number
          operation_id: string
          petty_cash_target_cents: number | null
          policy_id: string | null
          recorded_at: string
          retained_expected_cents: number | null
          shop_id: string
          shop_session_id: string
          supersedes_count_id: string | null
          variance_cents: number | null
          visibility_generation: number | null
        }
        Insert: {
          actor_role?: Database["public"]["Enums"]["shop_role"] | null
          actor_user_id: string
          basis_cents?: number | null
          basis_source: string
          blind_context_id?: string | null
          closing_attempt_seq: number
          closing_state?: Database["public"]["Enums"]["shop_session_state"]
          count_regime?: number
          counted_cents: number
          device_attested_awaiting_dependencies_count?: number | null
          device_attested_leased_count?: number | null
          device_attested_local_recovery_count?: number | null
          device_attested_needs_attention_count?: number | null
          device_attested_queued_count?: number | null
          device_attested_rejected_count?: number | null
          expected_cents?: number | null
          expected_deposit_cents?: number | null
          id: string
          known_unresolved_cash_op_count?: number
          local_unresolved_physical_count?: number | null
          membership_id?: string | null
          movement_net_cents: number
          movement_watermark: number
          operation_id: string
          petty_cash_target_cents?: number | null
          policy_id?: string | null
          recorded_at?: string
          retained_expected_cents?: number | null
          shop_id: string
          shop_session_id: string
          supersedes_count_id?: string | null
          variance_cents?: number | null
          visibility_generation?: number | null
        }
        Update: {
          actor_role?: Database["public"]["Enums"]["shop_role"] | null
          actor_user_id?: string
          basis_cents?: number | null
          basis_source?: string
          blind_context_id?: string | null
          closing_attempt_seq?: number
          closing_state?: Database["public"]["Enums"]["shop_session_state"]
          count_regime?: number
          counted_cents?: number
          device_attested_awaiting_dependencies_count?: number | null
          device_attested_leased_count?: number | null
          device_attested_local_recovery_count?: number | null
          device_attested_needs_attention_count?: number | null
          device_attested_queued_count?: number | null
          device_attested_rejected_count?: number | null
          expected_cents?: number | null
          expected_deposit_cents?: number | null
          id?: string
          known_unresolved_cash_op_count?: number
          local_unresolved_physical_count?: number | null
          membership_id?: string | null
          movement_net_cents?: number
          movement_watermark?: number
          operation_id?: string
          petty_cash_target_cents?: number | null
          policy_id?: string | null
          recorded_at?: string
          retained_expected_cents?: number | null
          shop_id?: string
          shop_session_id?: string
          supersedes_count_id?: string | null
          variance_cents?: number | null
          visibility_generation?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "cash_counts_context_fk"
            columns: [
              "shop_id",
              "shop_session_id",
              "closing_attempt_seq",
              "blind_context_id",
            ]
            isOneToOne: false
            referencedRelation: "closing_attempt_contexts"
            referencedColumns: [
              "shop_id",
              "session_id",
              "closing_attempt_seq",
              "context_id",
            ]
          },
          {
            foreignKeyName: "cash_counts_membership_fk"
            columns: ["shop_id", "membership_id"]
            isOneToOne: false
            referencedRelation: "shop_memberships"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "cash_counts_policy_fk"
            columns: ["shop_id", "policy_id"]
            isOneToOne: false
            referencedRelation: "cash_policies"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "cash_counts_shop_id_operation_id_shop_session_id_actor_use_fkey"
            columns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
          },
          {
            foreignKeyName: "cash_counts_shop_id_supersedes_count_id_shop_session_id_cl_fkey"
            columns: [
              "shop_id",
              "supersedes_count_id",
              "shop_session_id",
              "closing_attempt_seq",
            ]
            isOneToOne: false
            referencedRelation: "cash_counts"
            referencedColumns: [
              "shop_id",
              "id",
              "shop_session_id",
              "closing_attempt_seq",
            ]
          },
          {
            foreignKeyName: "cash_counts_shop_session_id_shop_id_closing_attempt_seq_cl_fkey"
            columns: [
              "shop_session_id",
              "shop_id",
              "closing_attempt_seq",
              "closing_state",
            ]
            isOneToOne: false
            referencedRelation: "shop_session_state_history"
            referencedColumns: ["session_id", "shop_id", "seq", "to_state"]
          },
        ]
      }
      cash_deposit_events: {
        Row: {
          actor_role: Database["public"]["Enums"]["shop_role"]
          actor_user_id: string
          amount_cents: number | null
          bank_reference: string | null
          custodian_user_id: string | null
          event_id: string
          event_seq: number
          event_type: string
          evidence_metadata: string | null
          giver_user_id: string | null
          note: string | null
          operation_id: string
          recorded_at: string
          request_id: string
          review_outcome: string | null
          shop_id: string
        }
        Insert: {
          actor_role: Database["public"]["Enums"]["shop_role"]
          actor_user_id: string
          amount_cents?: number | null
          bank_reference?: string | null
          custodian_user_id?: string | null
          event_id?: string
          event_seq: number
          event_type: string
          evidence_metadata?: string | null
          giver_user_id?: string | null
          note?: string | null
          operation_id: string
          recorded_at?: string
          request_id: string
          review_outcome?: string | null
          shop_id: string
        }
        Update: {
          actor_role?: Database["public"]["Enums"]["shop_role"]
          actor_user_id?: string
          amount_cents?: number | null
          bank_reference?: string | null
          custodian_user_id?: string | null
          event_id?: string
          event_seq?: number
          event_type?: string
          evidence_metadata?: string | null
          giver_user_id?: string | null
          note?: string | null
          operation_id?: string
          recorded_at?: string
          request_id?: string
          review_outcome?: string | null
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cash_deposit_events_shop_id_operation_id_fkey"
            columns: ["shop_id", "operation_id"]
            isOneToOne: true
            referencedRelation: "operations"
            referencedColumns: ["shop_id", "operation_id"]
          },
          {
            foreignKeyName: "cash_deposit_events_shop_id_operation_id_fkey"
            columns: ["shop_id", "operation_id"]
            isOneToOne: true
            referencedRelation: "stock_unresolved_physical_op_association_view"
            referencedColumns: ["shop_id", "operation_id"]
          },
          {
            foreignKeyName: "cash_deposit_events_shop_id_request_id_fkey"
            columns: ["shop_id", "request_id"]
            isOneToOne: false
            referencedRelation: "cash_deposit_requests"
            referencedColumns: ["shop_id", "request_id"]
          },
        ]
      }
      cash_deposit_requests: {
        Row: {
          amount_cents: number
          operation_id: string
          recorded_at: string
          request_id: string
          requester_user_id: string
          shop_id: string
          shop_session_id: string
        }
        Insert: {
          amount_cents: number
          operation_id: string
          recorded_at?: string
          request_id: string
          requester_user_id: string
          shop_id: string
          shop_session_id: string
        }
        Update: {
          amount_cents?: number
          operation_id?: string
          recorded_at?: string
          request_id?: string
          requester_user_id?: string
          shop_id?: string
          shop_session_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cash_deposit_requests_shop_id_operation_id_fkey"
            columns: ["shop_id", "operation_id"]
            isOneToOne: true
            referencedRelation: "operations"
            referencedColumns: ["shop_id", "operation_id"]
          },
          {
            foreignKeyName: "cash_deposit_requests_shop_id_operation_id_fkey"
            columns: ["shop_id", "operation_id"]
            isOneToOne: true
            referencedRelation: "stock_unresolved_physical_op_association_view"
            referencedColumns: ["shop_id", "operation_id"]
          },
          {
            foreignKeyName: "cash_deposit_requests_shop_session_id_shop_id_fkey"
            columns: ["shop_session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
        ]
      }
      cash_movements: {
        Row: {
          actor_user_id: string
          amount_cents: number
          bank_deposit_id: string | null
          delta_cents: number | null
          direction: string
          expense_id: string | null
          expense_payment_source: string | null
          id: string
          ledger_seq: number
          movement_type: string
          operation_id: string
          recorded_at: string
          repayment_id: string | null
          sale_amendment_tender_id: string | null
          sale_payment_id: string | null
          sale_payment_method: string | null
          sale_refund_payout_id: string | null
          sale_refund_payout_method: string | null
          shop_id: string
          shop_session_id: string
        }
        Insert: {
          actor_user_id: string
          amount_cents: number
          bank_deposit_id?: string | null
          delta_cents?: number | null
          direction: string
          expense_id?: string | null
          expense_payment_source?: string | null
          id?: string
          ledger_seq?: never
          movement_type: string
          operation_id: string
          recorded_at?: string
          repayment_id?: string | null
          sale_amendment_tender_id?: string | null
          sale_payment_id?: string | null
          sale_payment_method?: string | null
          sale_refund_payout_id?: string | null
          sale_refund_payout_method?: string | null
          shop_id: string
          shop_session_id: string
        }
        Update: {
          actor_user_id?: string
          amount_cents?: number
          bank_deposit_id?: string | null
          delta_cents?: number | null
          direction?: string
          expense_id?: string | null
          expense_payment_source?: string | null
          id?: string
          ledger_seq?: never
          movement_type?: string
          operation_id?: string
          recorded_at?: string
          repayment_id?: string | null
          sale_amendment_tender_id?: string | null
          sale_payment_id?: string | null
          sale_payment_method?: string | null
          sale_refund_payout_id?: string | null
          sale_refund_payout_method?: string | null
          shop_id?: string
          shop_session_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cash_movements_amendment_tender_fkey"
            columns: ["shop_id", "sale_amendment_tender_id"]
            isOneToOne: false
            referencedRelation: "sale_amendment_tenders"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "cash_movements_repayment_fk"
            columns: ["shop_id", "repayment_id"]
            isOneToOne: false
            referencedRelation: "credit_repayments"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "cash_movements_shop_id_bank_deposit_id_operation_id_shop_s_fkey"
            columns: [
              "shop_id",
              "bank_deposit_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
              "amount_cents",
            ]
            isOneToOne: false
            referencedRelation: "bank_deposits"
            referencedColumns: [
              "shop_id",
              "id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
              "amount_cents",
            ]
          },
          {
            foreignKeyName: "cash_movements_shop_id_expense_id_operation_id_shop_sessio_fkey"
            columns: [
              "shop_id",
              "expense_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
              "amount_cents",
              "expense_payment_source",
            ]
            isOneToOne: false
            referencedRelation: "expenses"
            referencedColumns: [
              "shop_id",
              "id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
              "amount_cents",
              "payment_source",
            ]
          },
          {
            foreignKeyName: "cash_movements_shop_id_operation_id_shop_session_id_actor__fkey"
            columns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
          },
          {
            foreignKeyName: "cash_movements_shop_id_sale_payment_id_operation_id_shop_s_fkey"
            columns: [
              "shop_id",
              "sale_payment_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
              "sale_payment_method",
              "amount_cents",
            ]
            isOneToOne: false
            referencedRelation: "sale_payments"
            referencedColumns: [
              "shop_id",
              "id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
              "method",
              "amount_cents",
            ]
          },
          {
            foreignKeyName: "cash_movements_shop_session_id_shop_id_fkey"
            columns: ["shop_session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
        ]
      }
      cash_opening_floats: {
        Row: {
          actor_user_id: string
          amount_cents: number
          id: string
          recorded_at: string
          shop_id: string
          shop_session_id: string
        }
        Insert: {
          actor_user_id: string
          amount_cents: number
          id: string
          recorded_at?: string
          shop_id: string
          shop_session_id: string
        }
        Update: {
          actor_user_id?: string
          amount_cents?: number
          id?: string
          recorded_at?: string
          shop_id?: string
          shop_session_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cash_opening_floats_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "cash_opening_floats_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cash_opening_floats_shop_session_id_shop_id_fkey"
            columns: ["shop_session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
        ]
      }
      cash_policies: {
        Row: {
          banking_weekdays: number[]
          created_by: string
          id: string
          petty_cash_target_cents: number
          recorded_at: string
          shop_id: string
          version_number: number
        }
        Insert: {
          banking_weekdays: number[]
          created_by: string
          id: string
          petty_cash_target_cents: number
          recorded_at?: string
          shop_id: string
          version_number: number
        }
        Update: {
          banking_weekdays?: number[]
          created_by?: string
          id?: string
          petty_cash_target_cents?: number
          recorded_at?: string
          shop_id?: string
          version_number?: number
        }
        Relationships: [
          {
            foreignKeyName: "cash_policies_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "cash_policies_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      cash_regime_cutover_anchors: {
        Row: {
          anchor_count_id: string
          anchor_counted_cents: number
          anchor_session_id: string
          evidence_class: string
          selected_at: string
          selected_by: string
          shop_id: string
        }
        Insert: {
          anchor_count_id: string
          anchor_counted_cents: number
          anchor_session_id: string
          evidence_class?: string
          selected_at?: string
          selected_by: string
          shop_id: string
        }
        Update: {
          anchor_count_id?: string
          anchor_counted_cents?: number
          anchor_session_id?: string
          evidence_class?: string
          selected_at?: string
          selected_by?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cash_regime_cutover_anchors_anchor_session_id_shop_id_fkey"
            columns: ["anchor_session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "cash_regime_cutover_anchors_shop_id_anchor_count_id_fkey"
            columns: ["shop_id", "anchor_count_id"]
            isOneToOne: false
            referencedRelation: "cash_counts"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "cash_regime_cutover_anchors_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "cash_regime_cutover_anchors_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      closing_attempt_contexts: {
        Row: {
          closing_attempt_seq: number
          context_id: string
          created_at: string
          session_id: string
          shop_id: string
          visibility_generation: number
        }
        Insert: {
          closing_attempt_seq: number
          context_id?: string
          created_at?: string
          session_id: string
          shop_id: string
          visibility_generation: number
        }
        Update: {
          closing_attempt_seq?: number
          context_id?: string
          created_at?: string
          session_id?: string
          shop_id?: string
          visibility_generation?: number
        }
        Relationships: [
          {
            foreignKeyName: "closing_attempt_contexts_session_id_shop_id_closing_attemp_fkey"
            columns: ["session_id", "shop_id", "closing_attempt_seq"]
            isOneToOne: false
            referencedRelation: "shop_session_state_history"
            referencedColumns: ["session_id", "shop_id", "seq"]
          },
          {
            foreignKeyName: "closing_attempt_contexts_session_id_shop_id_fkey"
            columns: ["session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
        ]
      }
      closing_regime_activation_gate: {
        Row: {
          capability_version: string
          enabled_at: string
          enabled_by: string
          id: boolean
        }
        Insert: {
          capability_version: string
          enabled_at?: string
          enabled_by: string
          id?: boolean
        }
        Update: {
          capability_version?: string
          enabled_at?: string
          enabled_by?: string
          id?: boolean
        }
        Relationships: []
      }
      closing_regime_activations: {
        Row: {
          activated_at: string
          activated_by: string
          boundary_closing_attempt_seq: number | null
          boundary_history_seq: number | null
          boundary_session_id: string | null
          capability_version: string
          shop_id: string
        }
        Insert: {
          activated_at?: string
          activated_by: string
          boundary_closing_attempt_seq?: number | null
          boundary_history_seq?: number | null
          boundary_session_id?: string | null
          capability_version: string
          shop_id: string
        }
        Update: {
          activated_at?: string
          activated_by?: string
          boundary_closing_attempt_seq?: number | null
          boundary_history_seq?: number | null
          boundary_session_id?: string | null
          capability_version?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "closing_regime_activations_boundary_session_id_shop_id_bou_fkey"
            columns: ["boundary_session_id", "shop_id", "boundary_history_seq"]
            isOneToOne: false
            referencedRelation: "shop_session_state_history"
            referencedColumns: ["session_id", "shop_id", "seq"]
          },
          {
            foreignKeyName: "closing_regime_activations_boundary_session_id_shop_id_fkey"
            columns: ["boundary_session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "closing_regime_activations_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "closing_regime_activations_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      closing_regime_cutover_classification: {
        Row: {
          classification: string
          classified_at: string
          closed_sessions_count: number
          closing_attempt_in_progress: boolean
          closing_context_present: boolean
          old_boundary_attempt_seq: number | null
          old_boundary_session_id: string | null
          session_counters_present: boolean
          session_state_at_m_a:
            | Database["public"]["Enums"]["shop_session_state"]
            | null
          shop_id: string
          stock_counts_count: number
        }
        Insert: {
          classification: string
          classified_at?: string
          closed_sessions_count: number
          closing_attempt_in_progress: boolean
          closing_context_present: boolean
          old_boundary_attempt_seq?: number | null
          old_boundary_session_id?: string | null
          session_counters_present: boolean
          session_state_at_m_a?:
            | Database["public"]["Enums"]["shop_session_state"]
            | null
          shop_id: string
          stock_counts_count: number
        }
        Update: {
          classification?: string
          classified_at?: string
          closed_sessions_count?: number
          closing_attempt_in_progress?: boolean
          closing_context_present?: boolean
          old_boundary_attempt_seq?: number | null
          old_boundary_session_id?: string | null
          session_counters_present?: boolean
          session_state_at_m_a?:
            | Database["public"]["Enums"]["shop_session_state"]
            | null
          shop_id?: string
          stock_counts_count?: number
        }
        Relationships: [
          {
            foreignKeyName: "closing_regime_cutover_classification_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "closing_regime_cutover_classification_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      conversion_lines: {
        Row: {
          conversion_id: string
          declared_loss: number
          id: string
          product_id: string
          product_kind: Database["public"]["Enums"]["product_kind"]
          quantity: number
          role: string
          shop_id: string
          unit_code: string
        }
        Insert: {
          conversion_id: string
          declared_loss?: number
          id: string
          product_id: string
          product_kind?: Database["public"]["Enums"]["product_kind"]
          quantity: number
          role: string
          shop_id: string
          unit_code: string
        }
        Update: {
          conversion_id?: string
          declared_loss?: number
          id?: string
          product_id?: string
          product_kind?: Database["public"]["Enums"]["product_kind"]
          quantity?: number
          role?: string
          shop_id?: string
          unit_code?: string
        }
        Relationships: [
          {
            foreignKeyName: "conversion_lines_product_id_shop_id_product_kind_unit_code_fkey"
            columns: ["product_id", "shop_id", "product_kind", "unit_code"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id", "shop_id", "kind", "unit_code"]
          },
          {
            foreignKeyName: "conversion_lines_shop_id_conversion_id_fkey"
            columns: ["shop_id", "conversion_id"]
            isOneToOne: false
            referencedRelation: "conversion_line_view"
            referencedColumns: ["shop_id", "conversion_id"]
          },
          {
            foreignKeyName: "conversion_lines_shop_id_conversion_id_fkey"
            columns: ["shop_id", "conversion_id"]
            isOneToOne: false
            referencedRelation: "inventory_conversions"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "conversion_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["unit_code"]
          },
          {
            foreignKeyName: "conversion_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["code"]
          },
        ]
      }
      credit_obligations: {
        Row: {
          ageing_basis: string
          customer_id: string
          due_on: string
          effective_limit_cents_applied: number | null
          id: string
          issued_on: string | null
          ledger_seq: number
          legacy_balance_id: string | null
          operation_id: string | null
          original_cents: number
          outstanding_before_cents: number | null
          recorded_at: string
          recorded_by: string
          recorded_membership_id: string
          sale_id: string | null
          shop_id: string
          source: string
        }
        Insert: {
          ageing_basis: string
          customer_id: string
          due_on: string
          effective_limit_cents_applied?: number | null
          id: string
          issued_on?: string | null
          ledger_seq: number
          legacy_balance_id?: string | null
          operation_id?: string | null
          original_cents: number
          outstanding_before_cents?: number | null
          recorded_at?: string
          recorded_by: string
          recorded_membership_id: string
          sale_id?: string | null
          shop_id: string
          source: string
        }
        Update: {
          ageing_basis?: string
          customer_id?: string
          due_on?: string
          effective_limit_cents_applied?: number | null
          id?: string
          issued_on?: string | null
          ledger_seq?: number
          legacy_balance_id?: string | null
          operation_id?: string | null
          original_cents?: number
          outstanding_before_cents?: number | null
          recorded_at?: string
          recorded_by?: string
          recorded_membership_id?: string
          sale_id?: string | null
          shop_id?: string
          source?: string
        }
        Relationships: [
          {
            foreignKeyName: "credit_obligations_customer_sale_fkey"
            columns: ["shop_id", "sale_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "sales"
            referencedColumns: ["shop_id", "id", "credit_customer_id"]
          },
          {
            foreignKeyName: "credit_obligations_recorded_membership_id_shop_id_recorded_fkey"
            columns: ["recorded_membership_id", "shop_id", "recorded_by"]
            isOneToOne: false
            referencedRelation: "shop_memberships"
            referencedColumns: ["id", "shop_id", "user_id"]
          },
          {
            foreignKeyName: "credit_obligations_sale_provenance_fkey"
            columns: ["shop_id", "sale_id", "operation_id"]
            isOneToOne: false
            referencedRelation: "sale_read_view"
            referencedColumns: ["shop_id", "sale_id", "operation_id"]
          },
          {
            foreignKeyName: "credit_obligations_sale_provenance_fkey"
            columns: ["shop_id", "sale_id", "operation_id"]
            isOneToOne: false
            referencedRelation: "sales"
            referencedColumns: ["shop_id", "id", "operation_id"]
          },
          {
            foreignKeyName: "credit_obligations_shop_id_customer_id_fkey"
            columns: ["shop_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["shop_id", "id"]
          },
        ]
      }
      credit_policies: {
        Row: {
          default_limit_cents: number
          recorded_at: string
          recorded_by: string
          recorded_membership_id: string
          request_id: string
          shop_id: string
          version_no: number
        }
        Insert: {
          default_limit_cents: number
          recorded_at?: string
          recorded_by: string
          recorded_membership_id: string
          request_id: string
          shop_id: string
          version_no: number
        }
        Update: {
          default_limit_cents?: number
          recorded_at?: string
          recorded_by?: string
          recorded_membership_id?: string
          request_id?: string
          shop_id?: string
          version_no?: number
        }
        Relationships: [
          {
            foreignKeyName: "credit_policies_recorded_membership_id_shop_id_recorded_by_fkey"
            columns: ["recorded_membership_id", "shop_id", "recorded_by"]
            isOneToOne: false
            referencedRelation: "shop_memberships"
            referencedColumns: ["id", "shop_id", "user_id"]
          },
          {
            foreignKeyName: "credit_policies_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "credit_policies_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      credit_repayment_allocations: {
        Row: {
          allocation_seq: number
          amount_cents: number
          customer_id: string
          obligation_id: string
          recorded_at: string
          repayment_id: string
          shop_id: string
        }
        Insert: {
          allocation_seq: number
          amount_cents: number
          customer_id: string
          obligation_id: string
          recorded_at?: string
          repayment_id: string
          shop_id: string
        }
        Update: {
          allocation_seq?: number
          amount_cents?: number
          customer_id?: string
          obligation_id?: string
          recorded_at?: string
          repayment_id?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "credit_repayment_allocations_shop_id_customer_id_obligatio_fkey"
            columns: ["shop_id", "customer_id", "obligation_id"]
            isOneToOne: false
            referencedRelation: "credit_obligations"
            referencedColumns: ["shop_id", "customer_id", "id"]
          },
          {
            foreignKeyName: "credit_repayment_allocations_shop_id_repayment_id_customer_fkey"
            columns: ["shop_id", "repayment_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "credit_repayments"
            referencedColumns: ["shop_id", "id", "customer_id"]
          },
        ]
      }
      credit_repayments: {
        Row: {
          actor_user_id: string
          amount_cents: number
          customer_id: string
          id: string
          method: string
          operation_id: string
          recorded_at: string
          shop_id: string
          shop_session_id: string
          terminal_approved: boolean | null
        }
        Insert: {
          actor_user_id: string
          amount_cents: number
          customer_id: string
          id: string
          method: string
          operation_id: string
          recorded_at?: string
          shop_id: string
          shop_session_id: string
          terminal_approved?: boolean | null
        }
        Update: {
          actor_user_id?: string
          amount_cents?: number
          customer_id?: string
          id?: string
          method?: string
          operation_id?: string
          recorded_at?: string
          shop_id?: string
          shop_session_id?: string
          terminal_approved?: boolean | null
        }
        Relationships: [
          {
            foreignKeyName: "credit_repayments_shop_id_customer_id_fkey"
            columns: ["shop_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "credit_repayments_shop_id_operation_id_shop_session_id_act_fkey"
            columns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
          },
          {
            foreignKeyName: "credit_repayments_shop_session_id_shop_id_fkey"
            columns: ["shop_session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
        ]
      }
      customer_credit_limits: {
        Row: {
          customer_id: string
          limit_cents: number
          recorded_at: string
          recorded_by: string
          recorded_membership_id: string
          request_id: string
          shop_id: string
          version_no: number
        }
        Insert: {
          customer_id: string
          limit_cents: number
          recorded_at?: string
          recorded_by: string
          recorded_membership_id: string
          request_id: string
          shop_id: string
          version_no: number
        }
        Update: {
          customer_id?: string
          limit_cents?: number
          recorded_at?: string
          recorded_by?: string
          recorded_membership_id?: string
          request_id?: string
          shop_id?: string
          version_no?: number
        }
        Relationships: [
          {
            foreignKeyName: "customer_credit_limits_recorded_membership_id_shop_id_reco_fkey"
            columns: ["recorded_membership_id", "shop_id", "recorded_by"]
            isOneToOne: false
            referencedRelation: "shop_memberships"
            referencedColumns: ["id", "shop_id", "user_id"]
          },
          {
            foreignKeyName: "customer_credit_limits_shop_id_customer_id_fkey"
            columns: ["shop_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["shop_id", "id"]
          },
        ]
      }
      customer_profile_versions: {
        Row: {
          customer_id: string
          name: string
          phone_e164: string
          recorded_at: string
          recorded_by: string
          shop_id: string
          surname: string
          version_no: number
        }
        Insert: {
          customer_id: string
          name: string
          phone_e164: string
          recorded_at?: string
          recorded_by: string
          shop_id: string
          surname: string
          version_no: number
        }
        Update: {
          customer_id?: string
          name?: string
          phone_e164?: string
          recorded_at?: string
          recorded_by?: string
          shop_id?: string
          surname?: string
          version_no?: number
        }
        Relationships: [
          {
            foreignKeyName: "customer_profile_versions_shop_id_customer_id_fkey"
            columns: ["shop_id", "customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["shop_id", "id"]
          },
        ]
      }
      customers: {
        Row: {
          created_at: string
          created_by: string
          id: string
          shop_id: string
        }
        Insert: {
          created_at?: string
          created_by: string
          id: string
          shop_id: string
        }
        Update: {
          created_at?: string
          created_by?: string
          id?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "customers_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "customers_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      device_actors: {
        Row: {
          actor_user_id: string
          device_id: string
          first_seen_at: string
          membership_id: string
          shop_id: string
        }
        Insert: {
          actor_user_id: string
          device_id: string
          first_seen_at?: string
          membership_id: string
          shop_id: string
        }
        Update: {
          actor_user_id?: string
          device_id?: string
          first_seen_at?: string
          membership_id?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "device_actors_membership_id_shop_id_actor_user_id_fkey"
            columns: ["membership_id", "shop_id", "actor_user_id"]
            isOneToOne: false
            referencedRelation: "shop_memberships"
            referencedColumns: ["id", "shop_id", "user_id"]
          },
          {
            foreignKeyName: "device_actors_shop_id_device_id_fkey"
            columns: ["shop_id", "device_id"]
            isOneToOne: false
            referencedRelation: "devices"
            referencedColumns: ["shop_id", "id"]
          },
        ]
      }
      devices: {
        Row: {
          first_seen_at: string
          first_seen_by: string
          id: string
          shop_id: string
        }
        Insert: {
          first_seen_at?: string
          first_seen_by: string
          id: string
          shop_id: string
        }
        Update: {
          first_seen_at?: string
          first_seen_by?: string
          id?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "devices_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "devices_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      digital_sale_policies: {
        Row: {
          ceiling_cents: number
          changed_at: string
          changed_by: string
          changed_membership_id: string
          enabled: boolean
          shop_id: string
          version_no: number
        }
        Insert: {
          ceiling_cents: number
          changed_at?: string
          changed_by: string
          changed_membership_id: string
          enabled: boolean
          shop_id: string
          version_no: number
        }
        Update: {
          ceiling_cents?: number
          changed_at?: string
          changed_by?: string
          changed_membership_id?: string
          enabled?: boolean
          shop_id?: string
          version_no?: number
        }
        Relationships: [
          {
            foreignKeyName: "digital_sale_policies_changed_membership_id_fkey"
            columns: ["changed_membership_id"]
            isOneToOne: false
            referencedRelation: "shop_memberships"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "digital_sale_policies_changed_membership_id_shop_id_change_fkey"
            columns: ["changed_membership_id", "shop_id", "changed_by"]
            isOneToOne: false
            referencedRelation: "shop_memberships"
            referencedColumns: ["id", "shop_id", "user_id"]
          },
          {
            foreignKeyName: "digital_sale_policies_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "digital_sale_policies_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      expense_categories: {
        Row: {
          code: string
          is_operating_expense: boolean
          label: string
          requires_purchase: boolean
        }
        Insert: {
          code: string
          is_operating_expense: boolean
          label: string
          requires_purchase: boolean
        }
        Update: {
          code?: string
          is_operating_expense?: boolean
          label?: string
          requires_purchase?: boolean
        }
        Relationships: []
      }
      expenses: {
        Row: {
          actor_user_id: string
          amount_cents: number
          business_date: string
          category_code: string
          description: string
          id: string
          operation_id: string
          payment_source: string
          purchase_id: string | null
          recorded_at: string
          shop_id: string
          shop_session_id: string | null
        }
        Insert: {
          actor_user_id: string
          amount_cents: number
          business_date: string
          category_code: string
          description: string
          id: string
          operation_id: string
          payment_source: string
          purchase_id?: string | null
          recorded_at?: string
          shop_id: string
          shop_session_id?: string | null
        }
        Update: {
          actor_user_id?: string
          amount_cents?: number
          business_date?: string
          category_code?: string
          description?: string
          id?: string
          operation_id?: string
          payment_source?: string
          purchase_id?: string | null
          recorded_at?: string
          shop_id?: string
          shop_session_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "expenses_category_code_fkey"
            columns: ["category_code"]
            isOneToOne: false
            referencedRelation: "expense_categories"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "expenses_operation_actor_fk"
            columns: ["shop_id", "operation_id", "actor_user_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["shop_id", "operation_id", "actor_user_id"]
          },
          {
            foreignKeyName: "expenses_shop_id_operation_id_shop_session_id_actor_user_i_fkey"
            columns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
          },
          {
            foreignKeyName: "expenses_shop_id_purchase_id_fkey"
            columns: ["shop_id", "purchase_id"]
            isOneToOne: false
            referencedRelation: "purchase_fulfilment_view"
            referencedColumns: ["shop_id", "purchase_id"]
          },
          {
            foreignKeyName: "expenses_shop_id_purchase_id_fkey"
            columns: ["shop_id", "purchase_id"]
            isOneToOne: false
            referencedRelation: "purchase_line_cost_view"
            referencedColumns: ["shop_id", "purchase_id"]
          },
          {
            foreignKeyName: "expenses_shop_id_purchase_id_fkey"
            columns: ["shop_id", "purchase_id"]
            isOneToOne: false
            referencedRelation: "purchases"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "expenses_shop_session_id_shop_id_fkey"
            columns: ["shop_session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
        ]
      }
      inventory_conversions: {
        Row: {
          actor_user_id: string
          id: string
          operation_id: string
          recorded_at: string
          shop_id: string
          shop_session_id: string
        }
        Insert: {
          actor_user_id: string
          id: string
          operation_id: string
          recorded_at?: string
          shop_id: string
          shop_session_id: string
        }
        Update: {
          actor_user_id?: string
          id?: string
          operation_id?: string
          recorded_at?: string
          shop_id?: string
          shop_session_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "inventory_conversions_shop_id_operation_id_shop_session_id_fkey"
            columns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
          },
          {
            foreignKeyName: "inventory_conversions_shop_session_id_shop_id_fkey"
            columns: ["shop_session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
        ]
      }
      inventory_cost_resolutions: {
        Row: {
          actor_user_id: string
          basis: string
          costed_before_milli: number
          entry_count_before: number
          evidence: string
          operation_id: string
          product_id: string
          recorded_at: string
          resolution_id: string
          resolved_quantity_milli: number
          shop_id: string
          shop_session_id: string
          total_cost_cents: number
          uncosted_before_milli: number
          value_before_subminor: number
        }
        Insert: {
          actor_user_id: string
          basis: string
          costed_before_milli: number
          entry_count_before: number
          evidence: string
          operation_id: string
          product_id: string
          recorded_at?: string
          resolution_id: string
          resolved_quantity_milli: number
          shop_id: string
          shop_session_id: string
          total_cost_cents: number
          uncosted_before_milli: number
          value_before_subminor: number
        }
        Update: {
          actor_user_id?: string
          basis?: string
          costed_before_milli?: number
          entry_count_before?: number
          evidence?: string
          operation_id?: string
          product_id?: string
          recorded_at?: string
          resolution_id?: string
          resolved_quantity_milli?: number
          shop_id?: string
          shop_session_id?: string
          total_cost_cents?: number
          uncosted_before_milli?: number
          value_before_subminor?: number
        }
        Relationships: [
          {
            foreignKeyName: "inventory_cost_resolutions_product_id_shop_id_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "inventory_balance_view"
            referencedColumns: ["product_id", "shop_id"]
          },
          {
            foreignKeyName: "inventory_cost_resolutions_product_id_shop_id_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "inventory_item_view"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "inventory_cost_resolutions_product_id_shop_id_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "inventory_cost_resolutions_product_id_shop_id_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["product_id", "shop_id"]
          },
          {
            foreignKeyName: "inventory_cost_resolutions_shop_id_operation_id_shop_sessi_fkey"
            columns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
          },
        ]
      }
      inventory_movements: {
        Row: {
          actor_user_id: string
          conversion_line_id: string | null
          id: string
          ledger_seq: number | null
          ledger_seq_basis: string
          movement_type: string
          opening_line_id: string | null
          operation_id: string
          product_id: string
          product_kind: Database["public"]["Enums"]["product_kind"]
          quantity_delta: number
          receipt_line_id: string | null
          reconciliation_line_id: string | null
          recorded_at: string
          sale_amendment_line_id: string | null
          sale_line_id: string | null
          shop_id: string
          shop_session_id: string
          unit_code: string
          write_off_line_id: string | null
        }
        Insert: {
          actor_user_id: string
          conversion_line_id?: string | null
          id?: string
          ledger_seq?: number | null
          ledger_seq_basis?: string
          movement_type: string
          opening_line_id?: string | null
          operation_id: string
          product_id: string
          product_kind?: Database["public"]["Enums"]["product_kind"]
          quantity_delta: number
          receipt_line_id?: string | null
          reconciliation_line_id?: string | null
          recorded_at?: string
          sale_amendment_line_id?: string | null
          sale_line_id?: string | null
          shop_id: string
          shop_session_id: string
          unit_code: string
          write_off_line_id?: string | null
        }
        Update: {
          actor_user_id?: string
          conversion_line_id?: string | null
          id?: string
          ledger_seq?: number | null
          ledger_seq_basis?: string
          movement_type?: string
          opening_line_id?: string | null
          operation_id?: string
          product_id?: string
          product_kind?: Database["public"]["Enums"]["product_kind"]
          quantity_delta?: number
          receipt_line_id?: string | null
          reconciliation_line_id?: string | null
          recorded_at?: string
          sale_amendment_line_id?: string | null
          sale_line_id?: string | null
          shop_id?: string
          shop_session_id?: string
          unit_code?: string
          write_off_line_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "inventory_movements_adjustment_source_fkey"
            columns: [
              "shop_id",
              "reconciliation_line_id",
              "product_id",
              "unit_code",
              "quantity_delta",
            ]
            isOneToOne: false
            referencedRelation: "stock_reconciliation_decision_lines"
            referencedColumns: [
              "shop_id",
              "id",
              "product_id",
              "unit_code",
              "approved_delta",
            ]
          },
          {
            foreignKeyName: "inventory_movements_amendment_source_fkey"
            columns: ["shop_id", "sale_amendment_line_id"]
            isOneToOne: false
            referencedRelation: "sale_amendment_lines"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "inventory_movements_product_id_shop_id_product_kind_unit_c_fkey"
            columns: ["product_id", "shop_id", "product_kind", "unit_code"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id", "shop_id", "kind", "unit_code"]
          },
          {
            foreignKeyName: "inventory_movements_shop_id_conversion_line_id_fkey"
            columns: ["shop_id", "conversion_line_id"]
            isOneToOne: false
            referencedRelation: "conversion_lines"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "inventory_movements_shop_id_opening_line_id_fkey"
            columns: ["shop_id", "opening_line_id"]
            isOneToOne: false
            referencedRelation: "inventory_opening_lines"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "inventory_movements_shop_id_operation_id_shop_session_id_a_fkey"
            columns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
          },
          {
            foreignKeyName: "inventory_movements_shop_id_receipt_line_id_fkey"
            columns: ["shop_id", "receipt_line_id"]
            isOneToOne: false
            referencedRelation: "receipt_lines"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "inventory_movements_shop_id_sale_line_id_fkey"
            columns: ["shop_id", "sale_line_id"]
            isOneToOne: false
            referencedRelation: "sale_lines"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "inventory_movements_shop_id_write_off_line_id_fkey"
            columns: ["shop_id", "write_off_line_id"]
            isOneToOne: false
            referencedRelation: "stock_write_off_lines"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "inventory_movements_shop_session_id_shop_id_fkey"
            columns: ["shop_session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "inventory_movements_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["unit_code"]
          },
          {
            foreignKeyName: "inventory_movements_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["code"]
          },
        ]
      }
      inventory_opening_line_costs: {
        Row: {
          actor_user_id: string
          cost_basis: string
          evidence: string | null
          line_cost_cents: number | null
          opening_id: string
          opening_line_id: string
          operation_id: string
          recorded_at: string
          shop_id: string
        }
        Insert: {
          actor_user_id: string
          cost_basis: string
          evidence?: string | null
          line_cost_cents?: number | null
          opening_id: string
          opening_line_id: string
          operation_id: string
          recorded_at?: string
          shop_id: string
        }
        Update: {
          actor_user_id?: string
          cost_basis?: string
          evidence?: string | null
          line_cost_cents?: number | null
          opening_id?: string
          opening_line_id?: string
          operation_id?: string
          recorded_at?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "inventory_opening_line_costs_shop_id_opening_id_fkey"
            columns: ["shop_id", "opening_id"]
            isOneToOne: false
            referencedRelation: "inventory_openings"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "inventory_opening_line_costs_shop_id_opening_line_id_fkey"
            columns: ["shop_id", "opening_line_id"]
            isOneToOne: true
            referencedRelation: "inventory_opening_lines"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "inventory_opening_line_costs_shop_id_operation_id_fkey"
            columns: ["shop_id", "operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["shop_id", "operation_id"]
          },
          {
            foreignKeyName: "inventory_opening_line_costs_shop_id_operation_id_fkey"
            columns: ["shop_id", "operation_id"]
            isOneToOne: false
            referencedRelation: "stock_unresolved_physical_op_association_view"
            referencedColumns: ["shop_id", "operation_id"]
          },
        ]
      }
      inventory_opening_lines: {
        Row: {
          id: string
          opening_id: string
          product_id: string
          product_kind: Database["public"]["Enums"]["product_kind"]
          quantity: number
          shop_id: string
          unit_code: string
        }
        Insert: {
          id: string
          opening_id: string
          product_id: string
          product_kind?: Database["public"]["Enums"]["product_kind"]
          quantity: number
          shop_id: string
          unit_code: string
        }
        Update: {
          id?: string
          opening_id?: string
          product_id?: string
          product_kind?: Database["public"]["Enums"]["product_kind"]
          quantity?: number
          shop_id?: string
          unit_code?: string
        }
        Relationships: [
          {
            foreignKeyName: "inventory_opening_lines_product_id_shop_id_product_kind_un_fkey"
            columns: ["product_id", "shop_id", "product_kind", "unit_code"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id", "shop_id", "kind", "unit_code"]
          },
          {
            foreignKeyName: "inventory_opening_lines_shop_id_opening_id_fkey"
            columns: ["shop_id", "opening_id"]
            isOneToOne: false
            referencedRelation: "inventory_openings"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "inventory_opening_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["unit_code"]
          },
          {
            foreignKeyName: "inventory_opening_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["code"]
          },
        ]
      }
      inventory_openings: {
        Row: {
          actor_user_id: string
          id: string
          operation_id: string
          recorded_at: string
          shop_id: string
          shop_session_id: string
        }
        Insert: {
          actor_user_id: string
          id: string
          operation_id: string
          recorded_at?: string
          shop_id: string
          shop_session_id: string
        }
        Update: {
          actor_user_id?: string
          id?: string
          operation_id?: string
          recorded_at?: string
          shop_id?: string
          shop_session_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "inventory_openings_shop_id_operation_id_shop_session_id_ac_fkey"
            columns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
          },
          {
            foreignKeyName: "inventory_openings_shop_session_id_shop_id_fkey"
            columns: ["shop_session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
        ]
      }
      operation_conflicts: {
        Row: {
          attempt_count: number
          first_conflicting_hash: string
          last_attempt_actor: string
          last_attempt_at: string
          operation_id: string
          shop_id: string
        }
        Insert: {
          attempt_count?: number
          first_conflicting_hash: string
          last_attempt_actor: string
          last_attempt_at?: string
          operation_id: string
          shop_id: string
        }
        Update: {
          attempt_count?: number
          first_conflicting_hash?: string
          last_attempt_actor?: string
          last_attempt_at?: string
          operation_id?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "operation_conflicts_shop_id_operation_id_fkey"
            columns: ["shop_id", "operation_id"]
            isOneToOne: true
            referencedRelation: "operations"
            referencedColumns: ["shop_id", "operation_id"]
          },
          {
            foreignKeyName: "operation_conflicts_shop_id_operation_id_fkey"
            columns: ["shop_id", "operation_id"]
            isOneToOne: true
            referencedRelation: "stock_unresolved_physical_op_association_view"
            referencedColumns: ["shop_id", "operation_id"]
          },
        ]
      }
      operation_dependencies: {
        Row: {
          depends_on_operation_id: string
          operation_id: string
          shop_id: string
        }
        Insert: {
          depends_on_operation_id: string
          operation_id: string
          shop_id: string
        }
        Update: {
          depends_on_operation_id?: string
          operation_id?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "operation_dependencies_shop_id_operation_id_fkey"
            columns: ["shop_id", "operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["shop_id", "operation_id"]
          },
          {
            foreignKeyName: "operation_dependencies_shop_id_operation_id_fkey"
            columns: ["shop_id", "operation_id"]
            isOneToOne: false
            referencedRelation: "stock_unresolved_physical_op_association_view"
            referencedColumns: ["shop_id", "operation_id"]
          },
        ]
      }
      operation_payloads: {
        Row: {
          operation_id: string
          payload: Json
          shop_id: string
        }
        Insert: {
          operation_id: string
          payload: Json
          shop_id: string
        }
        Update: {
          operation_id?: string
          payload?: Json
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "operation_payloads_shop_id_operation_id_fkey"
            columns: ["shop_id", "operation_id"]
            isOneToOne: true
            referencedRelation: "operations"
            referencedColumns: ["shop_id", "operation_id"]
          },
          {
            foreignKeyName: "operation_payloads_shop_id_operation_id_fkey"
            columns: ["shop_id", "operation_id"]
            isOneToOne: true
            referencedRelation: "stock_unresolved_physical_op_association_view"
            referencedColumns: ["shop_id", "operation_id"]
          },
        ]
      }
      operation_types: {
        Row: {
          code: string
          max_payload_version: number
          min_payload_version: number
        }
        Insert: {
          code: string
          max_payload_version: number
          min_payload_version: number
        }
        Update: {
          code?: string
          max_payload_version?: number
          min_payload_version?: number
        }
        Relationships: []
      }
      operations: {
        Row: {
          actor_role: Database["public"]["Enums"]["shop_role"]
          actor_user_id: string
          client_app_version: string | null
          client_created_at: string
          device_id: string | null
          envelope_version: number
          hash_version: number
          local_sequence: number | null
          operation_id: string
          operation_type: string
          payload_version: number
          processed_at: string | null
          received_at: string
          reservation_expires_at: string | null
          reservation_membership_id: string | null
          reservation_request_id: string | null
          result_code: string | null
          result_metadata: Json
          semantic_hash: string
          shop_id: string
          shop_session_id: string | null
          state: string
          timezone: string
        }
        Insert: {
          actor_role: Database["public"]["Enums"]["shop_role"]
          actor_user_id: string
          client_app_version?: string | null
          client_created_at: string
          device_id?: string | null
          envelope_version: number
          hash_version: number
          local_sequence?: number | null
          operation_id: string
          operation_type: string
          payload_version: number
          processed_at?: string | null
          received_at?: string
          reservation_expires_at?: string | null
          reservation_membership_id?: string | null
          reservation_request_id?: string | null
          result_code?: string | null
          result_metadata?: Json
          semantic_hash: string
          shop_id: string
          shop_session_id?: string | null
          state: string
          timezone: string
        }
        Update: {
          actor_role?: Database["public"]["Enums"]["shop_role"]
          actor_user_id?: string
          client_app_version?: string | null
          client_created_at?: string
          device_id?: string | null
          envelope_version?: number
          hash_version?: number
          local_sequence?: number | null
          operation_id?: string
          operation_type?: string
          payload_version?: number
          processed_at?: string | null
          received_at?: string
          reservation_expires_at?: string | null
          reservation_membership_id?: string | null
          reservation_request_id?: string | null
          result_code?: string | null
          result_metadata?: Json
          semantic_hash?: string
          shop_id?: string
          shop_session_id?: string | null
          state?: string
          timezone?: string
        }
        Relationships: [
          {
            foreignKeyName: "operations_operation_type_fkey"
            columns: ["operation_type"]
            isOneToOne: false
            referencedRelation: "operation_types"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "operations_reservation_membership_id_fkey"
            columns: ["reservation_membership_id"]
            isOneToOne: false
            referencedRelation: "shop_memberships"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "operations_shop_id_device_id_fkey"
            columns: ["shop_id", "device_id"]
            isOneToOne: false
            referencedRelation: "devices"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "operations_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "operations_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      owner_cash_variance_review_commands: {
        Row: {
          code: string
          current_state: Json
          outcome: string
          recorded_at: string
          request_hash: string
          resulting_revision: number | null
          review_command_id: string
          shop_id: string
        }
        Insert: {
          code: string
          current_state: Json
          outcome: string
          recorded_at?: string
          request_hash: string
          resulting_revision?: number | null
          review_command_id: string
          shop_id: string
        }
        Update: {
          code?: string
          current_state?: Json
          outcome?: string
          recorded_at?: string
          request_hash?: string
          resulting_revision?: number | null
          review_command_id?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "owner_cash_variance_review_commands_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "owner_cash_variance_review_commands_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      owner_cash_variance_reviews: {
        Row: {
          actor_membership_id: string
          actor_role: Database["public"]["Enums"]["shop_role"]
          actor_user_id: string
          cash_count_id: string
          closing_attempt_seq: number
          disposition: string
          note: string | null
          recorded_at: string
          request_hash: string
          review_command_id: string
          revision: number
          shop_id: string
          shop_session_id: string
          supersedes_revision: number | null
        }
        Insert: {
          actor_membership_id: string
          actor_role?: Database["public"]["Enums"]["shop_role"]
          actor_user_id: string
          cash_count_id: string
          closing_attempt_seq: number
          disposition: string
          note?: string | null
          recorded_at?: string
          request_hash: string
          review_command_id: string
          revision: number
          shop_id: string
          shop_session_id: string
          supersedes_revision?: number | null
        }
        Update: {
          actor_membership_id?: string
          actor_role?: Database["public"]["Enums"]["shop_role"]
          actor_user_id?: string
          cash_count_id?: string
          closing_attempt_seq?: number
          disposition?: string
          note?: string | null
          recorded_at?: string
          request_hash?: string
          review_command_id?: string
          revision?: number
          shop_id?: string
          shop_session_id?: string
          supersedes_revision?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "owner_cash_variance_reviews_actor_membership_id_shop_id_ac_fkey"
            columns: ["actor_membership_id", "shop_id", "actor_user_id"]
            isOneToOne: false
            referencedRelation: "shop_memberships"
            referencedColumns: ["id", "shop_id", "user_id"]
          },
          {
            foreignKeyName: "owner_cash_variance_reviews_shop_id_cash_count_id_shop_ses_fkey"
            columns: [
              "shop_id",
              "cash_count_id",
              "shop_session_id",
              "closing_attempt_seq",
            ]
            isOneToOne: false
            referencedRelation: "cash_counts"
            referencedColumns: [
              "shop_id",
              "id",
              "shop_session_id",
              "closing_attempt_seq",
            ]
          },
        ]
      }
      owner_expense_corrections: {
        Row: {
          actor_membership_id: string
          actor_user_id: string
          amount_delta_cents: number
          corrected_amount_cents: number | null
          corrected_category_code: string | null
          correction_accounting_date: string
          correction_type: string
          id: string
          operation_id: string
          original_amount_cents: number
          original_business_date: string
          original_category_code: string
          original_expense_id: string
          reason: string
          recorded_at: string
          shop_id: string
        }
        Insert: {
          actor_membership_id: string
          actor_user_id: string
          amount_delta_cents: number
          corrected_amount_cents?: number | null
          corrected_category_code?: string | null
          correction_accounting_date: string
          correction_type: string
          id?: string
          operation_id: string
          original_amount_cents: number
          original_business_date: string
          original_category_code: string
          original_expense_id: string
          reason: string
          recorded_at?: string
          shop_id: string
        }
        Update: {
          actor_membership_id?: string
          actor_user_id?: string
          amount_delta_cents?: number
          corrected_amount_cents?: number | null
          corrected_category_code?: string | null
          correction_accounting_date?: string
          correction_type?: string
          id?: string
          operation_id?: string
          original_amount_cents?: number
          original_business_date?: string
          original_category_code?: string
          original_expense_id?: string
          reason?: string
          recorded_at?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "owner_expense_corrections_actor_membership_id_shop_id_acto_fkey"
            columns: ["actor_membership_id", "shop_id", "actor_user_id"]
            isOneToOne: false
            referencedRelation: "shop_memberships"
            referencedColumns: ["id", "shop_id", "user_id"]
          },
          {
            foreignKeyName: "owner_expense_corrections_corrected_category_code_fkey"
            columns: ["corrected_category_code"]
            isOneToOne: false
            referencedRelation: "expense_categories"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "owner_expense_corrections_shop_id_operation_id_actor_user__fkey"
            columns: ["shop_id", "operation_id", "actor_user_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["shop_id", "operation_id", "actor_user_id"]
          },
          {
            foreignKeyName: "owner_expense_corrections_shop_id_original_expense_id_orig_fkey"
            columns: [
              "shop_id",
              "original_expense_id",
              "original_amount_cents",
              "original_category_code",
              "original_business_date",
            ]
            isOneToOne: false
            referencedRelation: "expenses"
            referencedColumns: [
              "shop_id",
              "id",
              "amount_cents",
              "category_code",
              "business_date",
            ]
          },
        ]
      }
      product_prices: {
        Row: {
          created_at: string
          created_by: string
          effective_from: string
          id: string
          price_cents: number
          product_id: string
          shop_id: string
          superseded_at: string | null
        }
        Insert: {
          created_at?: string
          created_by: string
          effective_from?: string
          id: string
          price_cents: number
          product_id: string
          shop_id: string
          superseded_at?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string
          effective_from?: string
          id?: string
          price_cents?: number
          product_id?: string
          shop_id?: string
          superseded_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "product_prices_product_shop_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "inventory_balance_view"
            referencedColumns: ["product_id", "shop_id"]
          },
          {
            foreignKeyName: "product_prices_product_shop_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "inventory_item_view"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "product_prices_product_shop_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "product_prices_product_shop_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["product_id", "shop_id"]
          },
        ]
      }
      product_stock_threshold_history: {
        Row: {
          changed_by: string
          effective_at: string
          low_stock_threshold: number | null
          product_id: string
          product_kind: Database["public"]["Enums"]["product_kind"]
          shop_id: string
          version: number
        }
        Insert: {
          changed_by: string
          effective_at?: string
          low_stock_threshold?: number | null
          product_id: string
          product_kind?: Database["public"]["Enums"]["product_kind"]
          shop_id: string
          version: number
        }
        Update: {
          changed_by?: string
          effective_at?: string
          low_stock_threshold?: number | null
          product_id?: string
          product_kind?: Database["public"]["Enums"]["product_kind"]
          shop_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "product_stock_threshold_history_product_id_product_kind_fkey"
            columns: ["product_id", "product_kind"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id", "kind"]
          },
          {
            foreignKeyName: "product_stock_threshold_history_product_id_product_kind_fkey"
            columns: ["product_id", "product_kind"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["product_id", "kind"]
          },
          {
            foreignKeyName: "product_stock_threshold_history_product_id_shop_id_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "inventory_balance_view"
            referencedColumns: ["product_id", "shop_id"]
          },
          {
            foreignKeyName: "product_stock_threshold_history_product_id_shop_id_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "inventory_item_view"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "product_stock_threshold_history_product_id_shop_id_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "product_stock_threshold_history_product_id_shop_id_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["product_id", "shop_id"]
          },
        ]
      }
      products: {
        Row: {
          created_at: string
          created_by: string
          id: string
          is_active: boolean
          kind: Database["public"]["Enums"]["product_kind"]
          name: string
          pricing_mode: Database["public"]["Enums"]["pricing_mode"]
          shop_id: string
          unit_code: string
          updated_at: string
          updated_by: string
        }
        Insert: {
          created_at?: string
          created_by: string
          id: string
          is_active?: boolean
          kind: Database["public"]["Enums"]["product_kind"]
          name: string
          pricing_mode: Database["public"]["Enums"]["pricing_mode"]
          shop_id: string
          unit_code: string
          updated_at?: string
          updated_by: string
        }
        Update: {
          created_at?: string
          created_by?: string
          id?: string
          is_active?: boolean
          kind?: Database["public"]["Enums"]["product_kind"]
          name?: string
          pricing_mode?: Database["public"]["Enums"]["pricing_mode"]
          shop_id?: string
          unit_code?: string
          updated_at?: string
          updated_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["unit_code"]
          },
          {
            foreignKeyName: "products_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["code"]
          },
        ]
      }
      purchase_line_costs: {
        Row: {
          line_cost_cents: number
          purchase_line_id: string
          shop_id: string
        }
        Insert: {
          line_cost_cents: number
          purchase_line_id: string
          shop_id: string
        }
        Update: {
          line_cost_cents?: number
          purchase_line_id?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "purchase_line_costs_shop_id_purchase_line_id_fkey"
            columns: ["shop_id", "purchase_line_id"]
            isOneToOne: true
            referencedRelation: "purchase_line_fulfilment_view"
            referencedColumns: ["shop_id", "purchase_line_id"]
          },
          {
            foreignKeyName: "purchase_line_costs_shop_id_purchase_line_id_fkey"
            columns: ["shop_id", "purchase_line_id"]
            isOneToOne: true
            referencedRelation: "purchase_lines"
            referencedColumns: ["shop_id", "id"]
          },
        ]
      }
      purchase_lines: {
        Row: {
          id: string
          product_id: string
          product_kind: Database["public"]["Enums"]["product_kind"]
          product_name: string
          purchase_id: string
          quantity: number
          shop_id: string
          unit_code: string
        }
        Insert: {
          id: string
          product_id: string
          product_kind?: Database["public"]["Enums"]["product_kind"]
          product_name: string
          purchase_id: string
          quantity: number
          shop_id: string
          unit_code: string
        }
        Update: {
          id?: string
          product_id?: string
          product_kind?: Database["public"]["Enums"]["product_kind"]
          product_name?: string
          purchase_id?: string
          quantity?: number
          shop_id?: string
          unit_code?: string
        }
        Relationships: [
          {
            foreignKeyName: "purchase_lines_product_id_shop_id_product_kind_unit_code_fkey"
            columns: ["product_id", "shop_id", "product_kind", "unit_code"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id", "shop_id", "kind", "unit_code"]
          },
          {
            foreignKeyName: "purchase_lines_shop_id_purchase_id_fkey"
            columns: ["shop_id", "purchase_id"]
            isOneToOne: false
            referencedRelation: "purchase_fulfilment_view"
            referencedColumns: ["shop_id", "purchase_id"]
          },
          {
            foreignKeyName: "purchase_lines_shop_id_purchase_id_fkey"
            columns: ["shop_id", "purchase_id"]
            isOneToOne: false
            referencedRelation: "purchase_line_cost_view"
            referencedColumns: ["shop_id", "purchase_id"]
          },
          {
            foreignKeyName: "purchase_lines_shop_id_purchase_id_fkey"
            columns: ["shop_id", "purchase_id"]
            isOneToOne: false
            referencedRelation: "purchases"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "purchase_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["unit_code"]
          },
          {
            foreignKeyName: "purchase_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["code"]
          },
        ]
      }
      purchases: {
        Row: {
          actor_user_id: string
          id: string
          operation_id: string
          origin: string
          purchase_date: string
          recorded_at: string
          shop_id: string
          shop_session_id: string
          supplier_id: string | null
          supplier_name: string
        }
        Insert: {
          actor_user_id: string
          id: string
          operation_id: string
          origin: string
          purchase_date: string
          recorded_at?: string
          shop_id: string
          shop_session_id: string
          supplier_id?: string | null
          supplier_name: string
        }
        Update: {
          actor_user_id?: string
          id?: string
          operation_id?: string
          origin?: string
          purchase_date?: string
          recorded_at?: string
          shop_id?: string
          shop_session_id?: string
          supplier_id?: string | null
          supplier_name?: string
        }
        Relationships: [
          {
            foreignKeyName: "purchases_shop_id_operation_id_shop_session_id_actor_user__fkey"
            columns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
          },
          {
            foreignKeyName: "purchases_shop_id_supplier_id_fkey"
            columns: ["shop_id", "supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "purchases_shop_session_id_shop_id_fkey"
            columns: ["shop_session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
        ]
      }
      receipt_excess_attention: {
        Row: {
          actor_user_id: string
          id: string
          operation_id: string
          product_id: string
          purchase_id: string
          purchase_line_id: string
          recorded_at: string
          remaining_thousandths: number
          shop_id: string
          shop_session_id: string
          submitted_thousandths: number
        }
        Insert: {
          actor_user_id: string
          id?: string
          operation_id: string
          product_id: string
          purchase_id: string
          purchase_line_id: string
          recorded_at?: string
          remaining_thousandths: number
          shop_id: string
          shop_session_id: string
          submitted_thousandths: number
        }
        Update: {
          actor_user_id?: string
          id?: string
          operation_id?: string
          product_id?: string
          purchase_id?: string
          purchase_line_id?: string
          recorded_at?: string
          remaining_thousandths?: number
          shop_id?: string
          shop_session_id?: string
          submitted_thousandths?: number
        }
        Relationships: [
          {
            foreignKeyName: "receipt_excess_attention_shop_id_operation_id_fkey"
            columns: ["shop_id", "operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["shop_id", "operation_id"]
          },
          {
            foreignKeyName: "receipt_excess_attention_shop_id_operation_id_fkey"
            columns: ["shop_id", "operation_id"]
            isOneToOne: false
            referencedRelation: "stock_unresolved_physical_op_association_view"
            referencedColumns: ["shop_id", "operation_id"]
          },
          {
            foreignKeyName: "receipt_excess_attention_shop_id_purchase_id_fkey"
            columns: ["shop_id", "purchase_id"]
            isOneToOne: false
            referencedRelation: "purchase_fulfilment_view"
            referencedColumns: ["shop_id", "purchase_id"]
          },
          {
            foreignKeyName: "receipt_excess_attention_shop_id_purchase_id_fkey"
            columns: ["shop_id", "purchase_id"]
            isOneToOne: false
            referencedRelation: "purchase_line_cost_view"
            referencedColumns: ["shop_id", "purchase_id"]
          },
          {
            foreignKeyName: "receipt_excess_attention_shop_id_purchase_id_fkey"
            columns: ["shop_id", "purchase_id"]
            isOneToOne: false
            referencedRelation: "purchases"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "receipt_excess_attention_shop_id_purchase_line_id_fkey"
            columns: ["shop_id", "purchase_line_id"]
            isOneToOne: false
            referencedRelation: "purchase_line_fulfilment_view"
            referencedColumns: ["shop_id", "purchase_line_id"]
          },
          {
            foreignKeyName: "receipt_excess_attention_shop_id_purchase_line_id_fkey"
            columns: ["shop_id", "purchase_line_id"]
            isOneToOne: false
            referencedRelation: "purchase_lines"
            referencedColumns: ["shop_id", "id"]
          },
        ]
      }
      receipt_lines: {
        Row: {
          id: string
          product_id: string
          product_kind: Database["public"]["Enums"]["product_kind"]
          purchase_id: string
          purchase_line_id: string
          quantity: number
          receipt_id: string
          shop_id: string
          unit_code: string
        }
        Insert: {
          id: string
          product_id: string
          product_kind?: Database["public"]["Enums"]["product_kind"]
          purchase_id: string
          purchase_line_id: string
          quantity: number
          receipt_id: string
          shop_id: string
          unit_code: string
        }
        Update: {
          id?: string
          product_id?: string
          product_kind?: Database["public"]["Enums"]["product_kind"]
          purchase_id?: string
          purchase_line_id?: string
          quantity?: number
          receipt_id?: string
          shop_id?: string
          unit_code?: string
        }
        Relationships: [
          {
            foreignKeyName: "receipt_lines_product_id_shop_id_product_kind_unit_code_fkey"
            columns: ["product_id", "shop_id", "product_kind", "unit_code"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id", "shop_id", "kind", "unit_code"]
          },
          {
            foreignKeyName: "receipt_lines_shop_id_purchase_id_purchase_line_id_product_fkey"
            columns: [
              "shop_id",
              "purchase_id",
              "purchase_line_id",
              "product_id",
            ]
            isOneToOne: false
            referencedRelation: "purchase_line_fulfilment_view"
            referencedColumns: [
              "shop_id",
              "purchase_id",
              "purchase_line_id",
              "product_id",
            ]
          },
          {
            foreignKeyName: "receipt_lines_shop_id_purchase_id_purchase_line_id_product_fkey"
            columns: [
              "shop_id",
              "purchase_id",
              "purchase_line_id",
              "product_id",
            ]
            isOneToOne: false
            referencedRelation: "purchase_lines"
            referencedColumns: ["shop_id", "purchase_id", "id", "product_id"]
          },
          {
            foreignKeyName: "receipt_lines_shop_id_receipt_id_purchase_id_fkey"
            columns: ["shop_id", "receipt_id", "purchase_id"]
            isOneToOne: false
            referencedRelation: "receipts"
            referencedColumns: ["shop_id", "id", "purchase_id"]
          },
          {
            foreignKeyName: "receipt_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["unit_code"]
          },
          {
            foreignKeyName: "receipt_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["code"]
          },
        ]
      }
      receipts: {
        Row: {
          actor_user_id: string
          id: string
          operation_id: string
          purchase_id: string
          recorded_at: string
          shop_id: string
          shop_session_id: string
        }
        Insert: {
          actor_user_id: string
          id: string
          operation_id: string
          purchase_id: string
          recorded_at?: string
          shop_id: string
          shop_session_id: string
        }
        Update: {
          actor_user_id?: string
          id?: string
          operation_id?: string
          purchase_id?: string
          recorded_at?: string
          shop_id?: string
          shop_session_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "receipts_shop_id_operation_id_shop_session_id_actor_user_i_fkey"
            columns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
          },
          {
            foreignKeyName: "receipts_shop_id_purchase_id_fkey"
            columns: ["shop_id", "purchase_id"]
            isOneToOne: false
            referencedRelation: "purchase_fulfilment_view"
            referencedColumns: ["shop_id", "purchase_id"]
          },
          {
            foreignKeyName: "receipts_shop_id_purchase_id_fkey"
            columns: ["shop_id", "purchase_id"]
            isOneToOne: false
            referencedRelation: "purchase_line_cost_view"
            referencedColumns: ["shop_id", "purchase_id"]
          },
          {
            foreignKeyName: "receipts_shop_id_purchase_id_fkey"
            columns: ["shop_id", "purchase_id"]
            isOneToOne: false
            referencedRelation: "purchases"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "receipts_shop_session_id_shop_id_fkey"
            columns: ["shop_session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
        ]
      }
      sale_amendment_inventory_overlap_claims: {
        Row: {
          amendment_id: string
          correction_line_id: string
          count_id: string
          creation_xid: unknown
          decision_line_id: string
          id: string
          product_id: string
          quantity: number
          recorded_at: string
          sale_id: string
          shop_id: string
        }
        Insert: {
          amendment_id: string
          correction_line_id: string
          count_id: string
          creation_xid?: unknown
          decision_line_id: string
          id: string
          product_id: string
          quantity: number
          recorded_at?: string
          sale_id: string
          shop_id: string
        }
        Update: {
          amendment_id?: string
          correction_line_id?: string
          count_id?: string
          creation_xid?: unknown
          decision_line_id?: string
          id?: string
          product_id?: string
          quantity?: number
          recorded_at?: string
          sale_id?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "sale_amendment_inventory_claim_count_line_fkey"
            columns: ["shop_id", "count_id", "product_id"]
            isOneToOne: false
            referencedRelation: "stock_count_lines"
            referencedColumns: ["shop_id", "count_id", "product_id"]
          },
          {
            foreignKeyName: "sale_amendment_inventory_claim_decision_fkey"
            columns: ["shop_id", "decision_line_id"]
            isOneToOne: false
            referencedRelation: "stock_reconciliation_decision_lines"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "sale_amendment_inventory_claim_event_fkey"
            columns: ["shop_id", "amendment_id", "sale_id"]
            isOneToOne: false
            referencedRelation: "sale_amendments"
            referencedColumns: ["shop_id", "id", "sale_id"]
          },
          {
            foreignKeyName: "sale_amendment_inventory_claim_line_fkey"
            columns: ["shop_id", "correction_line_id"]
            isOneToOne: true
            referencedRelation: "sale_amendment_lines"
            referencedColumns: ["shop_id", "id"]
          },
        ]
      }
      sale_amendment_lines: {
        Row: {
          amendment_id: string
          id: string
          inventory_effect_state: string
          line_number: number
          line_role: string
          line_total_cents: number
          original_amendment_line_id: string | null
          original_sale_line_id: string | null
          overlap_count_id: string | null
          pricing_mode: Database["public"]["Enums"]["pricing_mode"]
          product_id: string
          product_kind: Database["public"]["Enums"]["product_kind"]
          product_name: string
          product_price_id: string | null
          quantity: number
          return_disposition: string
          sale_id: string
          shop_id: string
          unit_code: string
          unit_price_cents: number
        }
        Insert: {
          amendment_id: string
          id: string
          inventory_effect_state?: string
          line_number: number
          line_role: string
          line_total_cents: number
          original_amendment_line_id?: string | null
          original_sale_line_id?: string | null
          overlap_count_id?: string | null
          pricing_mode: Database["public"]["Enums"]["pricing_mode"]
          product_id: string
          product_kind: Database["public"]["Enums"]["product_kind"]
          product_name: string
          product_price_id?: string | null
          quantity: number
          return_disposition?: string
          sale_id: string
          shop_id: string
          unit_code: string
          unit_price_cents: number
        }
        Update: {
          amendment_id?: string
          id?: string
          inventory_effect_state?: string
          line_number?: number
          line_role?: string
          line_total_cents?: number
          original_amendment_line_id?: string | null
          original_sale_line_id?: string | null
          overlap_count_id?: string | null
          pricing_mode?: Database["public"]["Enums"]["pricing_mode"]
          product_id?: string
          product_kind?: Database["public"]["Enums"]["product_kind"]
          product_name?: string
          product_price_id?: string | null
          quantity?: number
          return_disposition?: string
          sale_id?: string
          shop_id?: string
          unit_code?: string
          unit_price_cents?: number
        }
        Relationships: [
          {
            foreignKeyName: "sale_amendment_lines_event_fkey"
            columns: ["shop_id", "amendment_id", "sale_id"]
            isOneToOne: false
            referencedRelation: "sale_amendments"
            referencedColumns: ["shop_id", "id", "sale_id"]
          },
          {
            foreignKeyName: "sale_amendment_lines_original_fkey"
            columns: ["shop_id", "original_sale_line_id", "sale_id"]
            isOneToOne: false
            referencedRelation: "sale_lines"
            referencedColumns: ["shop_id", "id", "sale_id"]
          },
          {
            foreignKeyName: "sale_amendment_lines_overlap_count_fkey"
            columns: ["shop_id", "overlap_count_id"]
            isOneToOne: false
            referencedRelation: "stock_counts"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "sale_amendment_lines_price_provenance_fkey"
            columns: [
              "product_price_id",
              "product_id",
              "shop_id",
              "unit_price_cents",
            ]
            isOneToOne: false
            referencedRelation: "product_prices"
            referencedColumns: ["id", "product_id", "shop_id", "price_cents"]
          },
          {
            foreignKeyName: "sale_amendment_lines_prior_amendment_fkey"
            columns: ["shop_id", "original_amendment_line_id", "sale_id"]
            isOneToOne: false
            referencedRelation: "sale_amendment_lines"
            referencedColumns: ["shop_id", "id", "sale_id"]
          },
          {
            foreignKeyName: "sale_amendment_lines_product_snapshot_fkey"
            columns: [
              "product_id",
              "shop_id",
              "product_kind",
              "unit_code",
              "pricing_mode",
            ]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: [
              "id",
              "shop_id",
              "kind",
              "unit_code",
              "pricing_mode",
            ]
          },
          {
            foreignKeyName: "sale_amendment_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["unit_code"]
          },
          {
            foreignKeyName: "sale_amendment_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["code"]
          },
        ]
      }
      sale_amendment_tenders: {
        Row: {
          amendment_id: string
          amount_cents: number
          custody_state: string | null
          direction: number
          effect_type: string
          id: string
          sale_id: string
          shop_id: string
          tender_type: string
        }
        Insert: {
          amendment_id: string
          amount_cents: number
          custody_state?: string | null
          direction: number
          effect_type: string
          id: string
          sale_id: string
          shop_id: string
          tender_type: string
        }
        Update: {
          amendment_id?: string
          amount_cents?: number
          custody_state?: string | null
          direction?: number
          effect_type?: string
          id?: string
          sale_id?: string
          shop_id?: string
          tender_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "sale_amendment_tenders_event_fkey"
            columns: ["shop_id", "amendment_id", "sale_id"]
            isOneToOne: false
            referencedRelation: "sale_amendments"
            referencedColumns: ["shop_id", "id", "sale_id"]
          },
        ]
      }
      sale_amendments: {
        Row: {
          actor_role: Database["public"]["Enums"]["shop_role"]
          actor_user_id: string
          amendment_kind: string
          creation_xid: unknown
          event_session_id: string
          id: string
          operation_id: string
          original_sale_actor_user_id: string
          original_sale_operation_id: string
          original_sale_session_id: string
          recorded_at: string
          sale_id: string
          seq: number
          shop_id: string
          stock_effect_ack: string
        }
        Insert: {
          actor_role: Database["public"]["Enums"]["shop_role"]
          actor_user_id: string
          amendment_kind: string
          creation_xid?: unknown
          event_session_id: string
          id: string
          operation_id: string
          original_sale_actor_user_id: string
          original_sale_operation_id: string
          original_sale_session_id: string
          recorded_at?: string
          sale_id: string
          seq: number
          shop_id: string
          stock_effect_ack?: string
        }
        Update: {
          actor_role?: Database["public"]["Enums"]["shop_role"]
          actor_user_id?: string
          amendment_kind?: string
          creation_xid?: unknown
          event_session_id?: string
          id?: string
          operation_id?: string
          original_sale_actor_user_id?: string
          original_sale_operation_id?: string
          original_sale_session_id?: string
          recorded_at?: string
          sale_id?: string
          seq?: number
          shop_id?: string
          stock_effect_ack?: string
        }
        Relationships: [
          {
            foreignKeyName: "sale_amendments_event_session_fkey"
            columns: ["event_session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "sale_amendments_operation_fkey"
            columns: [
              "shop_id",
              "operation_id",
              "event_session_id",
              "actor_user_id",
              "actor_role",
            ]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
              "actor_role",
            ]
          },
          {
            foreignKeyName: "sale_amendments_original_sale_fkey"
            columns: [
              "shop_id",
              "sale_id",
              "original_sale_operation_id",
              "original_sale_session_id",
              "original_sale_actor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "sale_read_view"
            referencedColumns: [
              "shop_id",
              "sale_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
          },
          {
            foreignKeyName: "sale_amendments_original_sale_fkey"
            columns: [
              "shop_id",
              "sale_id",
              "original_sale_operation_id",
              "original_sale_session_id",
              "original_sale_actor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "sales"
            referencedColumns: [
              "shop_id",
              "id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
          },
        ]
      }
      sale_lines: {
        Row: {
          id: string
          line_number: number
          line_total_cents: number
          pricing_mode: Database["public"]["Enums"]["pricing_mode"]
          product_id: string
          product_kind: Database["public"]["Enums"]["product_kind"]
          product_name: string
          product_price_id: string | null
          quantity: number
          sale_id: string
          shop_id: string
          unit_code: string
          unit_price_cents: number
        }
        Insert: {
          id: string
          line_number: number
          line_total_cents: number
          pricing_mode: Database["public"]["Enums"]["pricing_mode"]
          product_id: string
          product_kind: Database["public"]["Enums"]["product_kind"]
          product_name: string
          product_price_id?: string | null
          quantity: number
          sale_id: string
          shop_id: string
          unit_code: string
          unit_price_cents: number
        }
        Update: {
          id?: string
          line_number?: number
          line_total_cents?: number
          pricing_mode?: Database["public"]["Enums"]["pricing_mode"]
          product_id?: string
          product_kind?: Database["public"]["Enums"]["product_kind"]
          product_name?: string
          product_price_id?: string | null
          quantity?: number
          sale_id?: string
          shop_id?: string
          unit_code?: string
          unit_price_cents?: number
        }
        Relationships: [
          {
            foreignKeyName: "sale_lines_price_provenance_fkey"
            columns: [
              "product_price_id",
              "product_id",
              "shop_id",
              "unit_price_cents",
            ]
            isOneToOne: false
            referencedRelation: "product_prices"
            referencedColumns: ["id", "product_id", "shop_id", "price_cents"]
          },
          {
            foreignKeyName: "sale_lines_product_snapshot_fkey"
            columns: [
              "product_id",
              "shop_id",
              "product_kind",
              "unit_code",
              "pricing_mode",
            ]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: [
              "id",
              "shop_id",
              "kind",
              "unit_code",
              "pricing_mode",
            ]
          },
          {
            foreignKeyName: "sale_lines_sale_fkey"
            columns: ["shop_id", "sale_id"]
            isOneToOne: false
            referencedRelation: "sale_read_view"
            referencedColumns: ["shop_id", "sale_id"]
          },
          {
            foreignKeyName: "sale_lines_sale_fkey"
            columns: ["shop_id", "sale_id"]
            isOneToOne: false
            referencedRelation: "sales"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "sale_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["unit_code"]
          },
          {
            foreignKeyName: "sale_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["code"]
          },
        ]
      }
      sale_payments: {
        Row: {
          actor_user_id: string
          amount_cents: number
          id: string
          method: string
          operation_id: string
          recorded_at: string
          sale_id: string
          shop_id: string
          shop_session_id: string
          terminal_approved: boolean | null
        }
        Insert: {
          actor_user_id: string
          amount_cents: number
          id: string
          method: string
          operation_id: string
          recorded_at?: string
          sale_id: string
          shop_id: string
          shop_session_id: string
          terminal_approved?: boolean | null
        }
        Update: {
          actor_user_id?: string
          amount_cents?: number
          id?: string
          method?: string
          operation_id?: string
          recorded_at?: string
          sale_id?: string
          shop_id?: string
          shop_session_id?: string
          terminal_approved?: boolean | null
        }
        Relationships: [
          {
            foreignKeyName: "sale_payments_shop_id_operation_id_shop_session_id_actor_u_fkey"
            columns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
          },
          {
            foreignKeyName: "sale_payments_shop_id_sale_id_operation_id_shop_session_id_fkey"
            columns: [
              "shop_id",
              "sale_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "sale_read_view"
            referencedColumns: [
              "shop_id",
              "sale_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
          },
          {
            foreignKeyName: "sale_payments_shop_id_sale_id_operation_id_shop_session_id_fkey"
            columns: [
              "shop_id",
              "sale_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "sales"
            referencedColumns: [
              "shop_id",
              "id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
          },
        ]
      }
      sales: {
        Row: {
          actor_user_id: string
          credit_customer_id: string | null
          id: string
          operation_id: string
          recorded_at: string
          shop_id: string
          shop_session_id: string
          total_cents: number
        }
        Insert: {
          actor_user_id: string
          credit_customer_id?: string | null
          id: string
          operation_id: string
          recorded_at?: string
          shop_id: string
          shop_session_id: string
          total_cents: number
        }
        Update: {
          actor_user_id?: string
          credit_customer_id?: string | null
          id?: string
          operation_id?: string
          recorded_at?: string
          shop_id?: string
          shop_session_id?: string
          total_cents?: number
        }
        Relationships: [
          {
            foreignKeyName: "sales_credit_customer_fkey"
            columns: ["shop_id", "credit_customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "sales_operation_fkey"
            columns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
          },
          {
            foreignKeyName: "sales_session_fkey"
            columns: ["shop_session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "sales_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sales_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shop_memberships: {
        Row: {
          created_at: string
          id: string
          revoked_at: string | null
          role: Database["public"]["Enums"]["shop_role"]
          shop_id: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          revoked_at?: string | null
          role: Database["public"]["Enums"]["shop_role"]
          shop_id: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          revoked_at?: string | null
          role?: Database["public"]["Enums"]["shop_role"]
          shop_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "shop_memberships_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_memberships_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shop_session_close_exception_items: {
        Row: {
          close_id: string
          item_code: string
          shop_id: string
        }
        Insert: {
          close_id: string
          item_code: string
          shop_id: string
        }
        Update: {
          close_id?: string
          item_code?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "shop_session_close_exception_items_shop_id_close_id_fkey"
            columns: ["shop_id", "close_id"]
            isOneToOne: false
            referencedRelation: "shop_session_close_exceptions"
            referencedColumns: ["shop_id", "close_id"]
          },
        ]
      }
      shop_session_close_exceptions: {
        Row: {
          authorized_at: string
          authorized_by: string
          authorizing_role: Database["public"]["Enums"]["shop_role"]
          close_id: string
          note: string | null
          reason_code: string
          shop_id: string
        }
        Insert: {
          authorized_at?: string
          authorized_by: string
          authorizing_role?: Database["public"]["Enums"]["shop_role"]
          close_id: string
          note?: string | null
          reason_code: string
          shop_id: string
        }
        Update: {
          authorized_at?: string
          authorized_by?: string
          authorizing_role?: Database["public"]["Enums"]["shop_role"]
          close_id?: string
          note?: string | null
          reason_code?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "shop_session_close_exceptions_shop_id_close_id_fkey"
            columns: ["shop_id", "close_id"]
            isOneToOne: true
            referencedRelation: "shop_session_closes"
            referencedColumns: ["shop_id", "close_id"]
          },
        ]
      }
      shop_session_closes: {
        Row: {
          cash_count_id: string | null
          cash_status: string
          close_id: string
          closed_history_seq: number
          closed_to_state: Database["public"]["Enums"]["shop_session_state"]
          closing_attempt_seq: number
          closing_to_state: Database["public"]["Enums"]["shop_session_state"]
          created_at: string
          mode: string
          request_hash: string
          session_id: string
          shop_id: string
          stock_count_id: string | null
          stock_status: string
        }
        Insert: {
          cash_count_id?: string | null
          cash_status: string
          close_id: string
          closed_history_seq: number
          closed_to_state?: Database["public"]["Enums"]["shop_session_state"]
          closing_attempt_seq: number
          closing_to_state?: Database["public"]["Enums"]["shop_session_state"]
          created_at?: string
          mode: string
          request_hash: string
          session_id: string
          shop_id: string
          stock_count_id?: string | null
          stock_status: string
        }
        Update: {
          cash_count_id?: string | null
          cash_status?: string
          close_id?: string
          closed_history_seq?: number
          closed_to_state?: Database["public"]["Enums"]["shop_session_state"]
          closing_attempt_seq?: number
          closing_to_state?: Database["public"]["Enums"]["shop_session_state"]
          created_at?: string
          mode?: string
          request_hash?: string
          session_id?: string
          shop_id?: string
          stock_count_id?: string | null
          stock_status?: string
        }
        Relationships: [
          {
            foreignKeyName: "shop_session_closes_session_id_shop_id_closed_history_seq__fkey"
            columns: [
              "session_id",
              "shop_id",
              "closed_history_seq",
              "closed_to_state",
            ]
            isOneToOne: false
            referencedRelation: "shop_session_state_history"
            referencedColumns: ["session_id", "shop_id", "seq", "to_state"]
          },
          {
            foreignKeyName: "shop_session_closes_session_id_shop_id_closing_attempt_seq_fkey"
            columns: [
              "session_id",
              "shop_id",
              "closing_attempt_seq",
              "closing_to_state",
            ]
            isOneToOne: false
            referencedRelation: "shop_session_state_history"
            referencedColumns: ["session_id", "shop_id", "seq", "to_state"]
          },
          {
            foreignKeyName: "shop_session_closes_session_id_shop_id_fkey"
            columns: ["session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "shop_session_closes_shop_id_cash_count_id_session_id_closi_fkey"
            columns: [
              "shop_id",
              "cash_count_id",
              "session_id",
              "closing_attempt_seq",
            ]
            isOneToOne: false
            referencedRelation: "cash_counts"
            referencedColumns: [
              "shop_id",
              "id",
              "shop_session_id",
              "closing_attempt_seq",
            ]
          },
          {
            foreignKeyName: "shop_session_closes_shop_id_stock_count_id_session_id_clos_fkey"
            columns: [
              "shop_id",
              "stock_count_id",
              "session_id",
              "closing_attempt_seq",
            ]
            isOneToOne: false
            referencedRelation: "stock_counts"
            referencedColumns: [
              "shop_id",
              "id",
              "shop_session_id",
              "closing_attempt_seq",
            ]
          },
        ]
      }
      shop_session_counters: {
        Row: {
          last_count_ordinal: number
          last_session_ordinal: number
          shop_id: string
          visibility_generation: number
        }
        Insert: {
          last_count_ordinal?: number
          last_session_ordinal?: number
          shop_id: string
          visibility_generation?: number
        }
        Update: {
          last_count_ordinal?: number
          last_session_ordinal?: number
          shop_id?: string
          visibility_generation?: number
        }
        Relationships: [
          {
            foreignKeyName: "shop_session_counters_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_session_counters_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shop_session_state_history: {
        Row: {
          actor_role: Database["public"]["Enums"]["shop_role"]
          changed_at: string
          changed_by: string
          from_state: Database["public"]["Enums"]["shop_session_state"] | null
          id: string
          seq: number
          session_id: string
          shop_id: string
          to_state: Database["public"]["Enums"]["shop_session_state"]
        }
        Insert: {
          actor_role: Database["public"]["Enums"]["shop_role"]
          changed_at?: string
          changed_by: string
          from_state?: Database["public"]["Enums"]["shop_session_state"] | null
          id?: string
          seq: number
          session_id: string
          shop_id: string
          to_state: Database["public"]["Enums"]["shop_session_state"]
        }
        Update: {
          actor_role?: Database["public"]["Enums"]["shop_role"]
          changed_at?: string
          changed_by?: string
          from_state?: Database["public"]["Enums"]["shop_session_state"] | null
          id?: string
          seq?: number
          session_id?: string
          shop_id?: string
          to_state?: Database["public"]["Enums"]["shop_session_state"]
        }
        Relationships: [
          {
            foreignKeyName: "shop_session_history_session_shop_fkey"
            columns: ["session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "shop_session_state_history_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_session_state_history_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shop_session_visibility_signals: {
        Row: {
          changed_at: string
          session_id: string
          shop_id: string
          state: Database["public"]["Enums"]["shop_session_state"]
          visibility_generation: number
        }
        Insert: {
          changed_at?: string
          session_id: string
          shop_id: string
          state: Database["public"]["Enums"]["shop_session_state"]
          visibility_generation: number
        }
        Update: {
          changed_at?: string
          session_id?: string
          shop_id?: string
          state?: Database["public"]["Enums"]["shop_session_state"]
          visibility_generation?: number
        }
        Relationships: [
          {
            foreignKeyName: "shop_session_visibility_signals_session_id_shop_id_fkey"
            columns: ["session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
        ]
      }
      shop_sessions: {
        Row: {
          business_date: string
          closed_at: string | null
          closed_by: string | null
          created_at: string
          id: string
          opened_at: string
          opened_by: string
          session_order_basis: string
          session_ordinal: number | null
          shop_id: string
          state: Database["public"]["Enums"]["shop_session_state"]
        }
        Insert: {
          business_date: string
          closed_at?: string | null
          closed_by?: string | null
          created_at?: string
          id: string
          opened_at: string
          opened_by: string
          session_order_basis?: string
          session_ordinal?: number | null
          shop_id: string
          state: Database["public"]["Enums"]["shop_session_state"]
        }
        Update: {
          business_date?: string
          closed_at?: string | null
          closed_by?: string | null
          created_at?: string
          id?: string
          opened_at?: string
          opened_by?: string
          session_order_basis?: string
          session_ordinal?: number | null
          shop_id?: string
          state?: Database["public"]["Enums"]["shop_session_state"]
        }
        Relationships: [
          {
            foreignKeyName: "shop_sessions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "shop_sessions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shops: {
        Row: {
          created_at: string
          id: string
          name: string
        }
        Insert: {
          created_at?: string
          id?: string
          name: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
        }
        Relationships: []
      }
      stock_count_line_unresolved_ops: {
        Row: {
          count_id: string
          count_line_product_id: string
          derived_physical_quantity: number | null
          observed_result_code: string
          observed_state: string
          operation_id: string
          operation_type: string
          original_session_id: string
          payload_semantic_hash: string
          product_id: string
          quantity_provenance_status: string
          shop_id: string
        }
        Insert: {
          count_id: string
          count_line_product_id: string
          derived_physical_quantity?: number | null
          observed_result_code: string
          observed_state: string
          operation_id: string
          operation_type: string
          original_session_id: string
          payload_semantic_hash: string
          product_id: string
          quantity_provenance_status?: string
          shop_id: string
        }
        Update: {
          count_id?: string
          count_line_product_id?: string
          derived_physical_quantity?: number | null
          observed_result_code?: string
          observed_state?: string
          operation_id?: string
          operation_type?: string
          original_session_id?: string
          payload_semantic_hash?: string
          product_id?: string
          quantity_provenance_status?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_count_line_unresolved_o_shop_id_count_id_count_line__fkey"
            columns: ["shop_id", "count_id", "count_line_product_id"]
            isOneToOne: false
            referencedRelation: "stock_count_lines"
            referencedColumns: ["shop_id", "count_id", "product_id"]
          },
          {
            foreignKeyName: "stock_count_line_unresolved_op_original_session_id_shop_id_fkey"
            columns: ["original_session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "stock_count_line_unresolved_ops_product_id_shop_id_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "inventory_balance_view"
            referencedColumns: ["product_id", "shop_id"]
          },
          {
            foreignKeyName: "stock_count_line_unresolved_ops_product_id_shop_id_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "inventory_item_view"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "stock_count_line_unresolved_ops_product_id_shop_id_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "stock_count_line_unresolved_ops_product_id_shop_id_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["product_id", "shop_id"]
          },
          {
            foreignKeyName: "stock_count_line_unresolved_ops_shop_id_operation_id_fkey"
            columns: ["shop_id", "operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["shop_id", "operation_id"]
          },
          {
            foreignKeyName: "stock_count_line_unresolved_ops_shop_id_operation_id_fkey"
            columns: ["shop_id", "operation_id"]
            isOneToOne: false
            referencedRelation: "stock_unresolved_physical_op_association_view"
            referencedColumns: ["shop_id", "operation_id"]
          },
        ]
      }
      stock_count_lines: {
        Row: {
          count_id: string
          counted_quantity: number
          difference: number | null
          entry_marker: string
          expected_quantity: number
          is_decidable: boolean | null
          product_id: string
          shop_id: string
          unit_code: string
        }
        Insert: {
          count_id: string
          counted_quantity: number
          difference?: number | null
          entry_marker: string
          expected_quantity: number
          is_decidable?: boolean | null
          product_id: string
          shop_id: string
          unit_code: string
        }
        Update: {
          count_id?: string
          counted_quantity?: number
          difference?: number | null
          entry_marker?: string
          expected_quantity?: number
          is_decidable?: boolean | null
          product_id?: string
          shop_id?: string
          unit_code?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_count_lines_product_id_shop_id_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "inventory_balance_view"
            referencedColumns: ["product_id", "shop_id"]
          },
          {
            foreignKeyName: "stock_count_lines_product_id_shop_id_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "inventory_item_view"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "stock_count_lines_product_id_shop_id_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "stock_count_lines_product_id_shop_id_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["product_id", "shop_id"]
          },
          {
            foreignKeyName: "stock_count_lines_shop_id_count_id_fkey"
            columns: ["shop_id", "count_id"]
            isOneToOne: false
            referencedRelation: "stock_counts"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "stock_count_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["unit_code"]
          },
          {
            foreignKeyName: "stock_count_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["code"]
          },
        ]
      }
      stock_count_regime_activations: {
        Row: {
          activated_at: string
          activated_by: string
          boundary_history_seq: number | null
          boundary_session_id: string | null
          shop_id: string
        }
        Insert: {
          activated_at?: string
          activated_by: string
          boundary_history_seq?: number | null
          boundary_session_id?: string | null
          shop_id: string
        }
        Update: {
          activated_at?: string
          activated_by?: string
          boundary_history_seq?: number | null
          boundary_session_id?: string | null
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_count_regime_activation_boundary_session_id_boundary_fkey"
            columns: ["boundary_session_id", "boundary_history_seq"]
            isOneToOne: false
            referencedRelation: "shop_session_state_history"
            referencedColumns: ["session_id", "seq"]
          },
          {
            foreignKeyName: "stock_count_regime_activations_boundary_session_id_shop_id_fkey"
            columns: ["boundary_session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "stock_count_regime_activations_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "stock_count_regime_activations_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: true
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_count_scope_exclusions: {
        Row: {
          count_id: string
          evaluated_expected_quantity: number
          exclusion_reason: string
          product_id: string
          shop_id: string
        }
        Insert: {
          count_id: string
          evaluated_expected_quantity: number
          exclusion_reason: string
          product_id: string
          shop_id: string
        }
        Update: {
          count_id?: string
          evaluated_expected_quantity?: number
          exclusion_reason?: string
          product_id?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_count_scope_exclusions_product_id_shop_id_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "inventory_balance_view"
            referencedColumns: ["product_id", "shop_id"]
          },
          {
            foreignKeyName: "stock_count_scope_exclusions_product_id_shop_id_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "inventory_item_view"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "stock_count_scope_exclusions_product_id_shop_id_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "stock_count_scope_exclusions_product_id_shop_id_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["product_id", "shop_id"]
          },
          {
            foreignKeyName: "stock_count_scope_exclusions_shop_id_count_id_fkey"
            columns: ["shop_id", "count_id"]
            isOneToOne: false
            referencedRelation: "stock_counts"
            referencedColumns: ["shop_id", "id"]
          },
        ]
      }
      stock_counts: {
        Row: {
          actor_membership_id: string
          actor_user_id: string
          blind_context_id: string
          closing_attempt_seq: number
          closing_history_id: string
          closing_to_state: Database["public"]["Enums"]["shop_session_state"]
          device_id: string
          id: string
          inventory_ledger_watermark: number | null
          inventory_watermark_basis: string
          local_unsynced_physical_count: number | null
          operation_id: string
          recorded_at: string
          shop_count_ordinal: number
          shop_id: string
          shop_session_id: string
          validity: string
          visibility_generation: number
        }
        Insert: {
          actor_membership_id: string
          actor_user_id: string
          blind_context_id: string
          closing_attempt_seq: number
          closing_history_id: string
          closing_to_state?: Database["public"]["Enums"]["shop_session_state"]
          device_id: string
          id: string
          inventory_ledger_watermark?: number | null
          inventory_watermark_basis?: string
          local_unsynced_physical_count?: number | null
          operation_id: string
          recorded_at?: string
          shop_count_ordinal: number
          shop_id: string
          shop_session_id: string
          validity?: string
          visibility_generation: number
        }
        Update: {
          actor_membership_id?: string
          actor_user_id?: string
          blind_context_id?: string
          closing_attempt_seq?: number
          closing_history_id?: string
          closing_to_state?: Database["public"]["Enums"]["shop_session_state"]
          device_id?: string
          id?: string
          inventory_ledger_watermark?: number | null
          inventory_watermark_basis?: string
          local_unsynced_physical_count?: number | null
          operation_id?: string
          recorded_at?: string
          shop_count_ordinal?: number
          shop_id?: string
          shop_session_id?: string
          validity?: string
          visibility_generation?: number
        }
        Relationships: [
          {
            foreignKeyName: "stock_counts_closing_history_id_shop_session_id_shop_id_cl_fkey"
            columns: [
              "closing_history_id",
              "shop_session_id",
              "shop_id",
              "closing_attempt_seq",
              "closing_to_state",
            ]
            isOneToOne: false
            referencedRelation: "shop_session_state_history"
            referencedColumns: [
              "id",
              "session_id",
              "shop_id",
              "seq",
              "to_state",
            ]
          },
          {
            foreignKeyName: "stock_counts_shop_id_actor_membership_id_fkey"
            columns: ["shop_id", "actor_membership_id"]
            isOneToOne: false
            referencedRelation: "shop_memberships"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "stock_counts_shop_id_device_id_fkey"
            columns: ["shop_id", "device_id"]
            isOneToOne: false
            referencedRelation: "devices"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "stock_counts_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "stock_counts_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_counts_shop_id_operation_id_shop_session_id_actor_us_fkey"
            columns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
          },
          {
            foreignKeyName: "stock_counts_shop_session_id_shop_id_fkey"
            columns: ["shop_session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
        ]
      }
      stock_receipt_line_costs: {
        Row: {
          actor_user_id: string
          cost_basis: string
          evidence: string | null
          line_cost_cents: number | null
          operation_id: string
          purchase_line_id: string
          receipt_line_id: string
          recorded_at: string
          shop_id: string
        }
        Insert: {
          actor_user_id: string
          cost_basis: string
          evidence?: string | null
          line_cost_cents?: number | null
          operation_id: string
          purchase_line_id: string
          receipt_line_id: string
          recorded_at?: string
          shop_id: string
        }
        Update: {
          actor_user_id?: string
          cost_basis?: string
          evidence?: string | null
          line_cost_cents?: number | null
          operation_id?: string
          purchase_line_id?: string
          receipt_line_id?: string
          recorded_at?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_receipt_line_costs_shop_id_operation_id_fkey"
            columns: ["shop_id", "operation_id"]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: ["shop_id", "operation_id"]
          },
          {
            foreignKeyName: "stock_receipt_line_costs_shop_id_operation_id_fkey"
            columns: ["shop_id", "operation_id"]
            isOneToOne: false
            referencedRelation: "stock_unresolved_physical_op_association_view"
            referencedColumns: ["shop_id", "operation_id"]
          },
          {
            foreignKeyName: "stock_receipt_line_costs_shop_id_purchase_line_id_fkey"
            columns: ["shop_id", "purchase_line_id"]
            isOneToOne: true
            referencedRelation: "purchase_line_fulfilment_view"
            referencedColumns: ["shop_id", "purchase_line_id"]
          },
          {
            foreignKeyName: "stock_receipt_line_costs_shop_id_purchase_line_id_fkey"
            columns: ["shop_id", "purchase_line_id"]
            isOneToOne: true
            referencedRelation: "purchase_lines"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "stock_receipt_line_costs_shop_id_receipt_line_id_fkey"
            columns: ["shop_id", "receipt_line_id"]
            isOneToOne: true
            referencedRelation: "receipt_lines"
            referencedColumns: ["shop_id", "id"]
          },
        ]
      }
      stock_reconciliation_decision_lines: {
        Row: {
          approved_delta: number | null
          count_id: string
          decision: string
          decision_id: string
          difference: number
          id: string
          is_decidable: boolean
          product_id: string
          reason_code: string
          shop_id: string
          unit_code: string
        }
        Insert: {
          approved_delta?: number | null
          count_id: string
          decision: string
          decision_id: string
          difference: number
          id: string
          is_decidable?: boolean
          product_id: string
          reason_code: string
          shop_id: string
          unit_code: string
        }
        Update: {
          approved_delta?: number | null
          count_id?: string
          decision?: string
          decision_id?: string
          difference?: number
          id?: string
          is_decidable?: boolean
          product_id?: string
          reason_code?: string
          shop_id?: string
          unit_code?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_reconciliation_decision_lines_decision_count_fkey"
            columns: ["shop_id", "decision_id", "count_id"]
            isOneToOne: false
            referencedRelation: "stock_reconciliation_decisions"
            referencedColumns: ["shop_id", "id", "count_id"]
          },
          {
            foreignKeyName: "stock_reconciliation_decision_shop_id_count_id_product_id__fkey"
            columns: [
              "shop_id",
              "count_id",
              "product_id",
              "unit_code",
              "difference",
              "is_decidable",
            ]
            isOneToOne: false
            referencedRelation: "stock_count_lines"
            referencedColumns: [
              "shop_id",
              "count_id",
              "product_id",
              "unit_code",
              "difference",
              "is_decidable",
            ]
          },
        ]
      }
      stock_reconciliation_decisions: {
        Row: {
          actor_membership_id: string
          actor_user_id: string
          count_id: string
          id: string
          operation_id: string
          recorded_at: string
          shop_id: string
        }
        Insert: {
          actor_membership_id: string
          actor_user_id: string
          count_id: string
          id: string
          operation_id: string
          recorded_at?: string
          shop_id: string
        }
        Update: {
          actor_membership_id?: string
          actor_user_id?: string
          count_id?: string
          id?: string
          operation_id?: string
          recorded_at?: string
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_reconciliation_decisions_shop_id_actor_membership_id_fkey"
            columns: ["shop_id", "actor_membership_id"]
            isOneToOne: false
            referencedRelation: "shop_memberships"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "stock_reconciliation_decisions_shop_id_count_id_fkey"
            columns: ["shop_id", "count_id"]
            isOneToOne: false
            referencedRelation: "stock_counts"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "stock_reconciliation_decisions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "stock_reconciliation_decisions_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_reconciliation_decisions_shop_id_operation_id_fkey"
            columns: ["shop_id", "operation_id"]
            isOneToOne: true
            referencedRelation: "operations"
            referencedColumns: ["shop_id", "operation_id"]
          },
          {
            foreignKeyName: "stock_reconciliation_decisions_shop_id_operation_id_fkey"
            columns: ["shop_id", "operation_id"]
            isOneToOne: true
            referencedRelation: "stock_unresolved_physical_op_association_view"
            referencedColumns: ["shop_id", "operation_id"]
          },
        ]
      }
      stock_write_off_lines: {
        Row: {
          id: string
          product_id: string
          product_kind: Database["public"]["Enums"]["product_kind"]
          quantity: number
          reason_code: string
          shop_id: string
          unit_code: string
          write_off_id: string
        }
        Insert: {
          id: string
          product_id: string
          product_kind?: Database["public"]["Enums"]["product_kind"]
          quantity: number
          reason_code: string
          shop_id: string
          unit_code: string
          write_off_id: string
        }
        Update: {
          id?: string
          product_id?: string
          product_kind?: Database["public"]["Enums"]["product_kind"]
          quantity?: number
          reason_code?: string
          shop_id?: string
          unit_code?: string
          write_off_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_write_off_lines_product_id_shop_id_product_kind_unit_fkey"
            columns: ["product_id", "shop_id", "product_kind", "unit_code"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id", "shop_id", "kind", "unit_code"]
          },
          {
            foreignKeyName: "stock_write_off_lines_shop_id_write_off_id_fkey"
            columns: ["shop_id", "write_off_id"]
            isOneToOne: false
            referencedRelation: "stock_write_offs"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "stock_write_off_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["unit_code"]
          },
          {
            foreignKeyName: "stock_write_off_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["code"]
          },
        ]
      }
      stock_write_offs: {
        Row: {
          actor_user_id: string
          id: string
          operation_id: string
          recorded_at: string
          shop_id: string
          shop_session_id: string
        }
        Insert: {
          actor_user_id: string
          id: string
          operation_id: string
          recorded_at?: string
          shop_id: string
          shop_session_id: string
        }
        Update: {
          actor_user_id?: string
          id?: string
          operation_id?: string
          recorded_at?: string
          shop_id?: string
          shop_session_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_write_offs_shop_id_operation_id_shop_session_id_acto_fkey"
            columns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
          },
          {
            foreignKeyName: "stock_write_offs_shop_session_id_shop_id_fkey"
            columns: ["shop_session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
        ]
      }
      suppliers: {
        Row: {
          created_at: string
          created_by: string
          id: string
          is_active: boolean
          name: string
          shop_id: string
          updated_at: string
          updated_by: string
        }
        Insert: {
          created_at?: string
          created_by: string
          id: string
          is_active?: boolean
          name: string
          shop_id: string
          updated_at?: string
          updated_by: string
        }
        Update: {
          created_at?: string
          created_by?: string
          id?: string
          is_active?: boolean
          name?: string
          shop_id?: string
          updated_at?: string
          updated_by?: string
        }
        Relationships: [
          {
            foreignKeyName: "suppliers_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "suppliers_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      units: {
        Row: {
          code: string
          max_decimals: number
          name: string
        }
        Insert: {
          code: string
          max_decimals: number
          name: string
        }
        Update: {
          code?: string
          max_decimals?: number
          name?: string
        }
        Relationships: []
      }
      worker_sync_checkin_heads: {
        Row: {
          actor_user_id: string
          app_version: string
          check_in_id: string
          device_id: string
          device_label: string
          membership_id: string
          observed_at: string
          pass_seq: number
          pending_count: number
          shop_id: string
        }
        Insert: {
          actor_user_id: string
          app_version: string
          check_in_id: string
          device_id: string
          device_label: string
          membership_id: string
          observed_at: string
          pass_seq: number
          pending_count: number
          shop_id: string
        }
        Update: {
          actor_user_id?: string
          app_version?: string
          check_in_id?: string
          device_id?: string
          device_label?: string
          membership_id?: string
          observed_at?: string
          pass_seq?: number
          pending_count?: number
          shop_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "worker_sync_checkin_heads_membership_id_shop_id_actor_user_fkey"
            columns: ["membership_id", "shop_id", "actor_user_id"]
            isOneToOne: false
            referencedRelation: "shop_memberships"
            referencedColumns: ["id", "shop_id", "user_id"]
          },
          {
            foreignKeyName: "worker_sync_checkin_heads_shop_id_device_id_fkey"
            columns: ["shop_id", "device_id"]
            isOneToOne: true
            referencedRelation: "devices"
            referencedColumns: ["shop_id", "id"]
          },
        ]
      }
    }
    Views: {
      bank_deposit_view: {
        Row: {
          actor_user_id: string | null
          amount_cents: string | null
          available_before_cents: string | null
          banked_on: string | null
          exceeds_available: boolean | null
          expected_deposit_cents: string | null
          id: string | null
          operation_id: string | null
          petty_cash_target_cents: string | null
          policy_id: string | null
          recorded_at: string | null
          shop_id: string | null
          shop_session_id: string | null
          variance_cents: string | null
        }
        Relationships: []
      }
      cash_count_view: {
        Row: {
          actor_user_id: string | null
          basis_cents: string | null
          basis_source: string | null
          closing_attempt_seq: number | null
          counted_cents: string | null
          expected_cents: string | null
          id: string | null
          is_current_attempt: boolean | null
          is_effective_tip: boolean | null
          movement_net_cents: string | null
          movement_watermark: number | null
          operation_id: string | null
          recorded_at: string | null
          shop_id: string | null
          shop_session_id: string | null
          supersedes_count_id: string | null
          variance_cents: string | null
        }
        Relationships: []
      }
      cash_movement_view: {
        Row: {
          actor_user_id: string | null
          bank_deposit_id: string | null
          expense_id: string | null
          id: string | null
          ledger_seq: number | null
          movement_type: string | null
          operation_id: string | null
          recorded_at: string | null
          sale_payment_id: string | null
          shop_id: string | null
          shop_session_id: string | null
          signed_delta_cents: string | null
        }
        Relationships: []
      }
      cash_opening_float_view: {
        Row: {
          actor_user_id: string | null
          amount_cents: string | null
          id: string | null
          recorded_at: string | null
          shop_id: string | null
          shop_session_id: string | null
        }
        Relationships: []
      }
      cash_policy_view: {
        Row: {
          banking_weekdays: number[] | null
          created_by: string | null
          id: string | null
          petty_cash_target_cents: string | null
          recorded_at: string | null
          shop_id: string | null
          version_number: number | null
        }
        Relationships: []
      }
      cash_position_view: {
        Row: {
          bankable_now_cents: string | null
          basis_cents: string | null
          basis_source: string | null
          cash_control_enabled: boolean | null
          expected_cash_cents: string | null
          is_banking_day: boolean | null
          is_negative: boolean | null
          ledger_watermark: number | null
          movement_net_cents: string | null
          petty_cash_target_cents: string | null
          shop_id: string | null
          shop_session_id: string | null
          state: Database["public"]["Enums"]["shop_session_state"] | null
        }
        Relationships: []
      }
      cash_session_reconciliation_view: {
        Row: {
          basis_cents: string | null
          basis_source: string | null
          cash_expenses_cents: string | null
          cash_sales_cents: string | null
          closing_attempt_seq: number | null
          count_valid: boolean | null
          counted_cents: string | null
          deposits_cents: string | null
          effective_count_id: string | null
          expected_cash_cents: string | null
          movement_net_cents: string | null
          shop_id: string | null
          shop_session_id: string | null
          state: Database["public"]["Enums"]["shop_session_state"] | null
          unresolved_cash_operation_count: number | null
          variance_cents: string | null
        }
        Relationships: []
      }
      closing_regime_rollout_status: {
        Row: {
          closing_regime_activated: boolean | null
          compatibility_classification: string | null
          current_session_state_at_m_a:
            | Database["public"]["Enums"]["shop_session_state"]
            | null
          deployment_enabled: boolean | null
          outstanding_action: string | null
          shop_id: string | null
          stock_regime_activated: boolean | null
        }
        Relationships: []
      }
      conversion_line_view: {
        Row: {
          actor_user_id: string | null
          conversion_id: string | null
          declared_loss_thousandths: string | null
          line_id: string | null
          operation_id: string | null
          product_id: string | null
          product_name: string | null
          quantity_thousandths: string | null
          recorded_at: string | null
          role: string | null
          shop_id: string | null
          shop_session_id: string | null
          unit_code: string | null
        }
        Relationships: [
          {
            foreignKeyName: "conversion_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["unit_code"]
          },
          {
            foreignKeyName: "conversion_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "inventory_conversions_shop_id_operation_id_shop_session_id_fkey"
            columns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
          },
          {
            foreignKeyName: "inventory_conversions_shop_session_id_shop_id_fkey"
            columns: ["shop_session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
        ]
      }
      credit_obligation_view: {
        Row: {
          ageing_basis: string | null
          allocated_cents: string | null
          customer_id: string | null
          display_kind: string | null
          due_on: string | null
          issued_on: string | null
          ledger_seq: number | null
          obligation_id: string | null
          original_cents: string | null
          payment_status: string | null
          recorded_at: string | null
          remaining_cents: string | null
          shop_id: string | null
          source: string | null
        }
        Relationships: []
      }
      credit_repayment_view: {
        Row: {
          allocations: Json | null
          amount_cents: string | null
          customer_id: string | null
          method: string | null
          recorded_at: string | null
          repayment_id: string | null
          shop_id: string | null
        }
        Relationships: []
      }
      customer_credit_position_view: {
        Row: {
          as_of_date: string | null
          available_headroom_cents: string | null
          ban_active: boolean | null
          ban_started_on: string | null
          ban_until_exclusive: string | null
          customer_id: string | null
          effective_limit_cents: string | null
          eligibility_reason: string | null
          eligible: boolean | null
          has_unpaid_overdue: boolean | null
          limit_configured: boolean | null
          oldest_open_due_on: string | null
          open_obligation_count: number | null
          outstanding_cents: string | null
          overdue_outstanding_cents: string | null
          shop_id: string | null
        }
        Relationships: []
      }
      customer_directory: {
        Row: {
          customer_id: string | null
          name: string | null
          phone_e164: string | null
          surname: string | null
        }
        Relationships: []
      }
      customer_identity_reveal_audit_view: {
        Row: {
          actor_role: Database["public"]["Enums"]["shop_role"] | null
          actor_user_id: string | null
          customer_id: string | null
          outcome: string | null
          reveal_context: string | null
          revealed_at: string | null
          shop_id: string | null
        }
        Relationships: []
      }
      expense_view: {
        Row: {
          actor_user_id: string | null
          amount_cents: string | null
          category_code: string | null
          description: string | null
          id: string | null
          is_operating_expense: boolean | null
          label: string | null
          operation_id: string | null
          payment_source: string | null
          purchase_id: string | null
          recorded_at: string | null
          shop_id: string | null
          shop_session_id: string | null
        }
        Relationships: []
      }
      inventory_balance_view: {
        Row: {
          expected_quantity_thousandths: string | null
          is_active: boolean | null
          is_initialized: boolean | null
          is_negative: boolean | null
          is_sellable: boolean | null
          last_movement_at: string | null
          movement_count: number | null
          name: string | null
          product_id: string | null
          shop_id: string | null
          unit_code: string | null
          unit_max_decimals: number | null
        }
        Relationships: [
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["unit_code"]
          },
          {
            foreignKeyName: "products_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["code"]
          },
        ]
      }
      inventory_item_view: {
        Row: {
          id: string | null
          is_active: boolean | null
          is_sellable: boolean | null
          max_decimals: number | null
          name: string | null
          shop_id: string | null
          unit_code: string | null
        }
        Relationships: [
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "products_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["unit_code"]
          },
          {
            foreignKeyName: "products_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["code"]
          },
        ]
      }
      inventory_movement_view: {
        Row: {
          actor_user_id: string | null
          conversion_line_id: string | null
          id: string | null
          movement_type: string | null
          opening_line_id: string | null
          operation_id: string | null
          product_id: string | null
          product_kind: Database["public"]["Enums"]["product_kind"] | null
          quantity_delta_thousandths: string | null
          reason_code: string | null
          receipt_line_id: string | null
          recorded_at: string | null
          sale_line_id: string | null
          shop_id: string | null
          shop_session_id: string | null
          unit_code: string | null
          write_off_line_id: string | null
        }
        Relationships: [
          {
            foreignKeyName: "inventory_movements_product_id_shop_id_product_kind_unit_c_fkey"
            columns: ["product_id", "shop_id", "product_kind", "unit_code"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id", "shop_id", "kind", "unit_code"]
          },
          {
            foreignKeyName: "inventory_movements_shop_id_conversion_line_id_fkey"
            columns: ["shop_id", "conversion_line_id"]
            isOneToOne: false
            referencedRelation: "conversion_lines"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "inventory_movements_shop_id_opening_line_id_fkey"
            columns: ["shop_id", "opening_line_id"]
            isOneToOne: false
            referencedRelation: "inventory_opening_lines"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "inventory_movements_shop_id_operation_id_shop_session_id_a_fkey"
            columns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
          },
          {
            foreignKeyName: "inventory_movements_shop_id_receipt_line_id_fkey"
            columns: ["shop_id", "receipt_line_id"]
            isOneToOne: false
            referencedRelation: "receipt_lines"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "inventory_movements_shop_id_sale_line_id_fkey"
            columns: ["shop_id", "sale_line_id"]
            isOneToOne: false
            referencedRelation: "sale_lines"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "inventory_movements_shop_id_write_off_line_id_fkey"
            columns: ["shop_id", "write_off_line_id"]
            isOneToOne: false
            referencedRelation: "stock_write_off_lines"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "inventory_movements_shop_session_id_shop_id_fkey"
            columns: ["shop_session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "inventory_movements_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["unit_code"]
          },
          {
            foreignKeyName: "inventory_movements_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["code"]
          },
        ]
      }
      product_stock_threshold_current_view: {
        Row: {
          changed_by: string | null
          effective_at: string | null
          low_stock_threshold: number | null
          product_id: string | null
          shop_id: string | null
          version: number | null
        }
        Relationships: [
          {
            foreignKeyName: "product_stock_threshold_history_product_id_shop_id_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "inventory_balance_view"
            referencedColumns: ["product_id", "shop_id"]
          },
          {
            foreignKeyName: "product_stock_threshold_history_product_id_shop_id_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "inventory_item_view"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "product_stock_threshold_history_product_id_shop_id_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "product_stock_threshold_history_product_id_shop_id_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["product_id", "shop_id"]
          },
        ]
      }
      purchase_fulfilment_view: {
        Row: {
          derived_state: string | null
          purchase_id: string | null
          shop_id: string | null
        }
        Relationships: []
      }
      purchase_line_cost_view: {
        Row: {
          derived_unit_cost_micros: string | null
          line_cost_cents: string | null
          origin: string | null
          product_id: string | null
          product_name: string | null
          purchase_date: string | null
          purchase_id: string | null
          purchase_line_id: string | null
          quantity_thousandths: string | null
          recorded_at: string | null
          shop_id: string | null
          supplier_id: string | null
          supplier_name: string | null
          unit_code: string | null
        }
        Relationships: [
          {
            foreignKeyName: "purchase_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["unit_code"]
          },
          {
            foreignKeyName: "purchase_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "purchases_shop_id_supplier_id_fkey"
            columns: ["shop_id", "supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["shop_id", "id"]
          },
        ]
      }
      purchase_line_fulfilment_view: {
        Row: {
          outstanding_thousandths: string | null
          over_received_thousandths: string | null
          product_id: string | null
          product_name: string | null
          purchase_id: string | null
          purchase_line_id: string | null
          purchased_thousandths: string | null
          received_thousandths: string | null
          shop_id: string | null
          unit_code: string | null
        }
        Relationships: [
          {
            foreignKeyName: "purchase_lines_shop_id_purchase_id_fkey"
            columns: ["shop_id", "purchase_id"]
            isOneToOne: false
            referencedRelation: "purchase_fulfilment_view"
            referencedColumns: ["shop_id", "purchase_id"]
          },
          {
            foreignKeyName: "purchase_lines_shop_id_purchase_id_fkey"
            columns: ["shop_id", "purchase_id"]
            isOneToOne: false
            referencedRelation: "purchase_line_cost_view"
            referencedColumns: ["shop_id", "purchase_id"]
          },
          {
            foreignKeyName: "purchase_lines_shop_id_purchase_id_fkey"
            columns: ["shop_id", "purchase_id"]
            isOneToOne: false
            referencedRelation: "purchases"
            referencedColumns: ["shop_id", "id"]
          },
          {
            foreignKeyName: "purchase_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["unit_code"]
          },
          {
            foreignKeyName: "purchase_lines_unit_code_fkey"
            columns: ["unit_code"]
            isOneToOne: false
            referencedRelation: "units"
            referencedColumns: ["code"]
          },
        ]
      }
      sale_line_read_view: {
        Row: {
          line_id: string | null
          line_number: number | null
          line_total_cents: string | null
          pricing_mode: Database["public"]["Enums"]["pricing_mode"] | null
          product_id: string | null
          product_kind: Database["public"]["Enums"]["product_kind"] | null
          product_name: string | null
          product_price_id: string | null
          quantity_thousandths: string | null
          sale_id: string | null
          shop_id: string | null
          unit_code: string | null
          unit_price_cents: string | null
        }
        Relationships: []
      }
      sale_payment_view: {
        Row: {
          actor_user_id: string | null
          amount_cents: string | null
          id: string | null
          method: string | null
          operation_id: string | null
          recorded_at: string | null
          sale_id: string | null
          shop_id: string | null
          shop_session_id: string | null
          terminal_approved: boolean | null
        }
        Relationships: []
      }
      sale_read_view: {
        Row: {
          actor_user_id: string | null
          operation_id: string | null
          recorded_at: string | null
          sale_id: string | null
          shop_id: string | null
          shop_session_id: string | null
          total_cents: string | null
        }
        Insert: {
          actor_user_id?: string | null
          operation_id?: string | null
          recorded_at?: string | null
          sale_id?: string | null
          shop_id?: string | null
          shop_session_id?: string | null
          total_cents?: never
        }
        Update: {
          actor_user_id?: string | null
          operation_id?: string | null
          recorded_at?: string | null
          sale_id?: string | null
          shop_id?: string | null
          shop_session_id?: string | null
          total_cents?: never
        }
        Relationships: [
          {
            foreignKeyName: "sales_operation_fkey"
            columns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
            isOneToOne: false
            referencedRelation: "operations"
            referencedColumns: [
              "shop_id",
              "operation_id",
              "shop_session_id",
              "actor_user_id",
            ]
          },
          {
            foreignKeyName: "sales_session_fkey"
            columns: ["shop_session_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_sessions"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "sales_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "sales_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      sale_tender_view: {
        Row: {
          actor_user_id: string | null
          card_amount_cents: string | null
          cash_amount_cents: string | null
          credit_amount_cents: string | null
          legacy_v1_untendered: boolean | null
          operation_id: string | null
          sale_id: string | null
          shop_id: string | null
          shop_session_id: string | null
          tender_recorded: boolean | null
          total_cents: string | null
        }
        Relationships: []
      }
      shop_catalogue_current: {
        Row: {
          is_active: boolean | null
          kind: Database["public"]["Enums"]["product_kind"] | null
          name: string | null
          price_cents: string | null
          price_effective_from: string | null
          price_id: string | null
          pricing_mode: Database["public"]["Enums"]["pricing_mode"] | null
          product_id: string | null
          shop_id: string | null
          unit_code: string | null
          unit_max_decimals: number | null
          unit_name: string | null
          updated_at: string | null
        }
        Relationships: [
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "products_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
      shop_product_price_history: {
        Row: {
          created_at: string | null
          created_by: string | null
          effective_from: string | null
          id: string | null
          price_cents: string | null
          product_id: string | null
          shop_id: string | null
          superseded_at: string | null
        }
        Insert: {
          created_at?: string | null
          created_by?: string | null
          effective_from?: string | null
          id?: string | null
          price_cents?: never
          product_id?: string | null
          shop_id?: string | null
          superseded_at?: string | null
        }
        Update: {
          created_at?: string | null
          created_by?: string | null
          effective_from?: string | null
          id?: string | null
          price_cents?: never
          product_id?: string | null
          shop_id?: string | null
          superseded_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "product_prices_product_shop_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "inventory_balance_view"
            referencedColumns: ["product_id", "shop_id"]
          },
          {
            foreignKeyName: "product_prices_product_shop_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "inventory_item_view"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "product_prices_product_shop_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id", "shop_id"]
          },
          {
            foreignKeyName: "product_prices_product_shop_fkey"
            columns: ["product_id", "shop_id"]
            isOneToOne: false
            referencedRelation: "shop_catalogue_current"
            referencedColumns: ["product_id", "shop_id"]
          },
        ]
      }
      stock_unresolved_physical_op_association_view: {
        Row: {
          count_id: string | null
          count_line_product_id: string | null
          count_session_ordinal: number | null
          current_result_code: string | null
          current_state: string | null
          derived_physical_quantity: number | null
          difference: number | null
          operation_id: string | null
          operation_session_ordinal: number | null
          operation_type: string | null
          original_session_id: string | null
          payload_semantic_hash: string | null
          product_id: string | null
          quantity_provenance_status: string | null
          represented_by_count_adjustment: boolean | null
          session_order_unknown: boolean | null
          shop_id: string | null
        }
        Relationships: [
          {
            foreignKeyName: "operations_operation_type_fkey"
            columns: ["operation_type"]
            isOneToOne: false
            referencedRelation: "operation_types"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "operations_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "closing_regime_rollout_status"
            referencedColumns: ["shop_id"]
          },
          {
            foreignKeyName: "operations_shop_id_fkey"
            columns: ["shop_id"]
            isOneToOne: false
            referencedRelation: "shops"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Functions: {
      activate_shop_session: {
        Args: { p_session_id: string }
        Returns: {
          business_date: string
          closed_at: string | null
          closed_by: string | null
          created_at: string
          id: string
          opened_at: string
          opened_by: string
          session_order_basis: string
          session_ordinal: number | null
          shop_id: string
          state: Database["public"]["Enums"]["shop_session_state"]
        }
        SetofOptions: {
          from: "*"
          to: "shop_sessions"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      activate_stock_count_regime: {
        Args: { p_activated_by: string; p_shop_id: string }
        Returns: Json
      }
      authorize_revoked_local_recovery: {
        Args: {
          p_actor_membership_id?: string
          p_device_id: string
          p_revoked_actor_user_id: string
          p_shop_id: string
        }
        Returns: Json
      }
      bank_deposit_record: { Args: { p_envelope: Json }; Returns: Json }
      begin_shop_closing: {
        Args: { p_session_id: string }
        Returns: {
          business_date: string
          closed_at: string | null
          closed_by: string | null
          created_at: string
          id: string
          opened_at: string
          opened_by: string
          session_order_basis: string
          session_ordinal: number | null
          shop_id: string
          state: Database["public"]["Enums"]["shop_session_state"]
        }
        SetofOptions: {
          from: "*"
          to: "shop_sessions"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      begin_shop_closing_v2: {
        Args: { p_blind_contract: number; p_session_id: string }
        Returns: {
          business_date: string
          closed_at: string | null
          closed_by: string | null
          created_at: string
          id: string
          opened_at: string
          opened_by: string
          session_order_basis: string
          session_ordinal: number | null
          shop_id: string
          state: Database["public"]["Enums"]["shop_session_state"]
        }
        SetofOptions: {
          from: "*"
          to: "shop_sessions"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      cash_count: { Args: { p_envelope: Json }; Returns: Json }
      cash_deposit_command: { Args: { p_envelope: Json }; Returns: Json }
      cash_deposit_custody_v1: { Args: { p_shop_id: string }; Returns: Json }
      cash_deposit_eligible_custodians_v1: {
        Args: { p_shop_id: string }
        Returns: Json
      }
      close_shop_session: {
        Args: { p_session_id: string }
        Returns: {
          business_date: string
          closed_at: string | null
          closed_by: string | null
          created_at: string
          id: string
          opened_at: string
          opened_by: string
          session_order_basis: string
          session_ordinal: number | null
          shop_id: string
          state: Database["public"]["Enums"]["shop_session_state"]
        }
        SetofOptions: {
          from: "*"
          to: "shop_sessions"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      close_shop_session_v2: {
        Args: {
          p_blind_contract: Json
          p_close_id: string
          p_closing_attempt_seq: number
          p_session_id: string
        }
        Returns: Json
      }
      close_shop_session_with_exception: {
        Args: {
          p_acknowledged_items: string[]
          p_close_id: string
          p_closing_attempt_seq: number
          p_note: string
          p_reason_code: string
          p_session_id: string
        }
        Returns: Json
      }
      correct_sale: { Args: { p_envelope: Json }; Returns: Json }
      create_evidence_upload_intent: {
        Args: {
          p_kind_code: string
          p_request_id: string
          p_subject_id: string
        }
        Returns: {
          evidence_id: string
          expires_at: string
          object_path: string
          state: string
        }[]
      }
      create_product: {
        Args: {
          p_kind: Database["public"]["Enums"]["product_kind"]
          p_name: string
          p_price_cents: number
          p_price_id: string
          p_pricing_mode: Database["public"]["Enums"]["pricing_mode"]
          p_product_id: string
          p_shop_id: string
          p_unit_code: string
        }
        Returns: {
          created_at: string
          created_by: string
          id: string
          is_active: boolean
          kind: Database["public"]["Enums"]["product_kind"]
          name: string
          pricing_mode: Database["public"]["Enums"]["pricing_mode"]
          shop_id: string
          unit_code: string
          updated_at: string
          updated_by: string
        }
        SetofOptions: {
          from: "*"
          to: "products"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      create_sale: { Args: { p_envelope: Json }; Returns: Json }
      create_supplier: {
        Args: { p_name: string; p_shop_id: string; p_supplier_id: string }
        Returns: {
          created_at: string
          created_by: string
          id: string
          is_active: boolean
          name: string
          shop_id: string
          updated_at: string
          updated_by: string
        }
        SetofOptions: {
          from: "*"
          to: "suppliers"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      digital_sale_policy: { Args: { p_shop_id: string }; Returns: Json }
      enable_closing_regime_activation: {
        Args: { p_capability_version: string; p_enabled_by: string }
        Returns: Json
      }
      evidence_cleanup_candidates: {
        Args: { p_limit?: number }
        Returns: {
          bucket_id: string
          object_path: string
          reason_code: string
        }[]
      }
      evidence_finalize_context: {
        Args: { p_evidence_id: string; p_verified_user_id: string }
        Returns: {
          bucket_id: string
          declared_content_type: string
          object_etag: string
          object_id: string
          object_owner: string
          object_owner_id: string
          object_path: string
          object_present: boolean
          object_size: number
          object_version: string
          status: string
        }[]
      }
      evidence_retrieval_handle: {
        Args: { p_evidence_id: string }
        Returns: {
          bucket_id: string
          object_path: string
        }[]
      }
      expense_record: { Args: { p_envelope: Json }; Returns: Json }
      finalize_evidence: {
        Args: {
          p_declared_content_type: string
          p_detected_content_type: string
          p_evidence_id: string
          p_finalizer_version: string
          p_sha256: string
          p_size: number
          p_storage_etag: string
          p_storage_object_id: string
          p_storage_owner: string
          p_storage_owner_id: string
          p_storage_version: string
          p_verified_user_id: string
        }
        Returns: Json
      }
      get_cash_count_context: {
        Args: { p_session_id: string; p_shop_id: string }
        Returns: Json
      }
      get_cash_count_result: {
        Args: { p_session_id: string; p_shop_id: string }
        Returns: Json
      }
      get_cash_count_submit_status: {
        Args: { p_operation_id: string; p_shop_id: string }
        Returns: Json
      }
      get_cash_variance_review_state: {
        Args: { p_cash_count_id: string; p_shop_id: string }
        Returns: Json
      }
      get_cash_visibility_state: {
        Args: { p_session_id: string; p_shop_id: string }
        Returns: Json
      }
      get_credit_repayment_detail: {
        Args: { p_repayment_id: string; p_shop_id: string }
        Returns: Json
      }
      get_customer_credit_position: {
        Args: { p_customer_id: string; p_shop_id: string }
        Returns: Json
      }
      get_session_close_prerequisites: {
        Args: { p_session_id: string; p_shop_id: string }
        Returns: Json
      }
      get_session_close_result: {
        Args: { p_session_id: string; p_shop_id: string }
        Returns: Json
      }
      get_stock_count_result: {
        Args: { p_count_id: string; p_shop_id: string }
        Returns: Json
      }
      get_stock_count_submit_status: {
        Args: { p_operation_id: string; p_shop_id: string }
        Returns: Json
      }
      get_stock_reconciliation_status: {
        Args: { p_operation_id: string; p_shop_id: string }
        Returns: Json
      }
      inventory_convert: { Args: { p_envelope: Json }; Returns: Json }
      inventory_cost_resolve: { Args: { p_envelope: Json }; Returns: Json }
      inventory_costing_activate: { Args: { p_envelope: Json }; Returns: Json }
      inventory_costing_checkpoint_attest: {
        Args: { p_envelope: Json }
        Returns: Json
      }
      inventory_costing_declaration_save_v1: {
        Args: { p_envelope: Json }
        Returns: Json
      }
      inventory_costing_declarations_v1: {
        Args: { p_shop_id: string }
        Returns: Json
      }
      inventory_costing_status_v1: {
        Args: { p_shop_id: string }
        Returns: Json
      }
      inventory_opening_balance: { Args: { p_envelope: Json }; Returns: Json }
      inventory_stock_receive: { Args: { p_envelope: Json }; Returns: Json }
      inventory_write_off: { Args: { p_envelope: Json }; Returns: Json }
      list_count_scope: {
        Args: { p_session_id: string; p_shop_id: string }
        Returns: Json
      }
      list_customer_credit_obligations: {
        Args: {
          p_after_cursor?: string
          p_customer_id: string
          p_limit?: number
          p_shop_id: string
          p_status?: string
        }
        Returns: Json
      }
      list_customer_credit_repayments: {
        Args: {
          p_after_cursor?: string
          p_customer_id: string
          p_limit?: number
          p_shop_id: string
        }
        Returns: Json
      }
      list_emergency_cost_attention: {
        Args: { p_shop_id: string }
        Returns: Json
      }
      list_excess_delivery_attention: {
        Args: { p_cursor?: Json; p_limit?: number; p_shop_id: string }
        Returns: Json
      }
      list_owner_expense_attention: {
        Args: {
          p_after_operation_id?: string
          p_after_received_at?: string
          p_limit?: number
          p_shop_id: string
        }
        Returns: Json
      }
      list_receiving_lines: { Args: { p_shop_id: string }; Returns: Json }
      list_stock_products: { Args: { p_shop_id: string }; Returns: Json }
      list_stock_reconciliation: { Args: { p_shop_id: string }; Returns: Json }
      luna_begin_first_owner_registration_v1: {
        Args: { p_email: string }
        Returns: Json
      }
      luna_bind_first_owner_auth_user_v1: {
        Args: { p_user_id: string }
        Returns: undefined
      }
      luna_create_first_owner_shop_v1: {
        Args: { p_request_id: string; p_shop_name: string }
        Returns: Json
      }
      luna_deployment_readiness_v1: { Args: never; Returns: Json }
      luna_find_auth_user_v1: { Args: { p_email: string }; Returns: string }
      luna_first_owner_setup_state_v1: { Args: never; Returns: Json }
      luna_first_owner_status_v1: { Args: never; Returns: Json }
      luna_owner_cancel_worker_invitation_v1: {
        Args: { p_invitation_id: string }
        Returns: Json
      }
      luna_owner_create_worker_invitation_v1: {
        Args: { p_email: string; p_shop_id: string }
        Returns: Json
      }
      luna_owner_rename_shop_v1: {
        Args: { p_expected_name: string; p_name: string; p_shop_id: string }
        Returns: Json
      }
      luna_owner_revoke_worker_v1: {
        Args: { p_membership_id: string; p_shop_id: string }
        Returns: Json
      }
      luna_owner_setup_readiness_v1: {
        Args: { p_shop_id: string }
        Returns: Json
      }
      luna_owner_worker_directory_v1: {
        Args: { p_shop_id: string }
        Returns: Json
      }
      luna_record_first_owner_attempt_v1: {
        Args: { p_event_code: string }
        Returns: undefined
      }
      luna_worker_invitation_delivery_context_v1: {
        Args: { p_actor_user_id: string; p_invitation_id: string }
        Returns: Json
      }
      luna_worker_invitation_delivery_result_v1: {
        Args: {
          p_actor_user_id: string
          p_delivery_status: string
          p_invitation_id: string
          p_user_id: string
        }
        Returns: undefined
      }
      luna_worker_pending_invitations_v1: { Args: never; Returns: Json }
      luna_worker_redeem_invitation_v1: {
        Args: { p_invitation_id: string }
        Returns: Json
      }
      open_shop_session: {
        Args: { p_session_id: string; p_shop_id: string }
        Returns: {
          business_date: string
          closed_at: string | null
          closed_by: string | null
          created_at: string
          id: string
          opened_at: string
          opened_by: string
          session_order_basis: string
          session_ordinal: number | null
          shop_id: string
          state: Database["public"]["Enums"]["shop_session_state"]
        }
        SetofOptions: {
          from: "*"
          to: "shop_sessions"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      owner_activity_feed_v2: {
        Args: {
          p_cursor?: Json
          p_event_class?: string
          p_from?: string
          p_limit?: number
          p_session_id?: string
          p_shop_id: string
          p_to?: string
        }
        Returns: Json
      }
      owner_activity_page: {
        Args: { p_cursor?: Json; p_limit?: number; p_shop_id: string }
        Returns: Json
      }
      owner_attention_page: {
        Args: { p_cursor?: Json; p_limit?: number; p_shop_id: string }
        Returns: Json
      }
      owner_attention_quality_totals: {
        Args: { p_shop_id: string }
        Returns: Json
      }
      owner_cash_cutover_provenance_v1: {
        Args: { p_shop_id: string }
        Returns: Json
      }
      owner_cash_summary: { Args: { p_shop_id: string }; Returns: Json }
      owner_cash_summary_sprint12: {
        Args: { p_shop_id: string }
        Returns: Json
      }
      owner_cash_summary_v2: { Args: { p_shop_id: string }; Returns: Json }
      owner_cash_variance_subject: {
        Args: { p_cash_count_id: string; p_shop_id: string }
        Returns: Json
      }
      owner_closing_context: {
        Args: { p_session_id: string; p_shop_id: string }
        Returns: Json
      }
      owner_correct_expense_v1: { Args: { p_envelope: Json }; Returns: Json }
      owner_credit_customers_page_v1: {
        Args: {
          p_after_customer_ref?: string
          p_limit?: number
          p_shop_id: string
        }
        Returns: Json
      }
      owner_credit_summary: { Args: { p_shop_id: string }; Returns: Json }
      owner_customer_management: { Args: { p_shop_id: string }; Returns: Json }
      owner_decide_refund_approval_v1: {
        Args: {
          p_decision: string
          p_note?: string
          p_request_id: string
          p_shop_id: string
        }
        Returns: Json
      }
      owner_expense_register_v1: {
        Args: {
          p_category?: string
          p_cursor?: Json
          p_from_date?: string
          p_limit?: number
          p_payment_source?: string
          p_shop_id: string
          p_to_date_exclusive?: string
        }
        Returns: Json
      }
      owner_expense_register_v2: {
        Args: {
          p_category?: string
          p_cursor?: Json
          p_from_date?: string
          p_limit?: number
          p_payment_source?: string
          p_shop_id: string
          p_to_date_exclusive?: string
        }
        Returns: Json
      }
      owner_expense_register_v3: {
        Args: {
          p_category?: string
          p_cursor?: Json
          p_from_date?: string
          p_limit?: number
          p_payment_source?: string
          p_shop_id: string
          p_to_date_exclusive?: string
        }
        Returns: Json
      }
      owner_financial_performance_v1: {
        Args: {
          p_from_date: string
          p_shop_id: string
          p_to_date_exclusive: string
        }
        Returns: Json
      }
      owner_financial_performance_v2: {
        Args: {
          p_from_date: string
          p_shop_id: string
          p_to_date_exclusive: string
        }
        Returns: Json
      }
      owner_financial_position_v1: {
        Args: { p_as_of_business_date: string; p_shop_id: string }
        Returns: Json
      }
      owner_freshness_summary: { Args: { p_shop_id: string }; Returns: Json }
      owner_home_summary: { Args: { p_shop_id: string }; Returns: Json }
      owner_inventory_valuation_v1: {
        Args: { p_shop_id: string }
        Returns: Json
      }
      owner_last_verified_cash_v1: {
        Args: { p_shop_id: string }
        Returns: Json
      }
      owner_local_recovery_claims_page: {
        Args: { p_cursor?: Json; p_limit?: number; p_shop_id: string }
        Returns: Json
      }
      owner_operations_workforce_v1: {
        Args: { p_shop_id: string }
        Returns: Json
      }
      owner_record_off_session_expense_v1: {
        Args: { p_envelope: Json }
        Returns: Json
      }
      owner_record_operating_expense_v1: {
        Args: { p_envelope: Json }
        Returns: Json
      }
      owner_refund_approval_queue_v1: {
        Args: { p_shop_id: string }
        Returns: Json
      }
      owner_refund_policy_v1: { Args: { p_shop_id: string }; Returns: Json }
      owner_register_customer: {
        Args: {
          p_customer_id: string
          p_id_number: string
          p_identity_inspected: boolean
          p_name: string
          p_phone: string
          p_shop_id: string
          p_surname: string
        }
        Returns: Json
      }
      owner_report_cash_v1: {
        Args: { p_anchor_date?: string; p_period: string; p_shop_id: string }
        Returns: Json
      }
      owner_report_cash_v2: {
        Args: { p_anchor_date?: string; p_period: string; p_shop_id: string }
        Returns: Json
      }
      owner_report_cash_v3: {
        Args: { p_anchor_date?: string; p_period: string; p_shop_id: string }
        Returns: Json
      }
      owner_report_cash_v4: {
        Args: { p_anchor_date?: string; p_period: string; p_shop_id: string }
        Returns: Json
      }
      owner_report_cash_v5: {
        Args: { p_anchor_date?: string; p_period: string; p_shop_id: string }
        Returns: Json
      }
      owner_report_credit_v1: {
        Args: { p_anchor_date?: string; p_period: string; p_shop_id: string }
        Returns: Json
      }
      owner_report_procurement_v1: {
        Args: { p_anchor_date?: string; p_period: string; p_shop_id: string }
        Returns: Json
      }
      owner_report_profitability_v1: {
        Args: { p_anchor_date?: string; p_period: string; p_shop_id: string }
        Returns: Json
      }
      owner_report_refund_settlement_v1: {
        Args: { p_anchor_date?: string; p_period: string; p_shop_id: string }
        Returns: Json
      }
      owner_report_sales_v1: {
        Args: { p_anchor_date?: string; p_period: string; p_shop_id: string }
        Returns: Json
      }
      owner_report_stock_v1: {
        Args: { p_anchor_date?: string; p_period: string; p_shop_id: string }
        Returns: Json
      }
      owner_resolution_subject: {
        Args: {
          p_shop_id: string
          p_subject_id: string
          p_subject_kind: string
        }
        Returns: Json
      }
      owner_sale_detail_v1: {
        Args: { p_sale_id: string; p_shop_id: string }
        Returns: Json
      }
      owner_sale_detail_v2: {
        Args: { p_sale_id: string; p_shop_id: string }
        Returns: Json
      }
      owner_sale_refund_preview_v1: {
        Args: { p_plan?: Json; p_sale_id: string; p_shop_id: string }
        Returns: Json
      }
      owner_sales_summary: {
        Args: { p_shop_id: string; p_window?: string }
        Returns: Json
      }
      owner_sales_summary_sprint12: {
        Args: { p_shop_id: string; p_window?: string }
        Returns: Json
      }
      owner_session_history_v1: {
        Args: { p_cursor?: Json; p_limit?: number; p_shop_id: string }
        Returns: Json
      }
      owner_session_windows: { Args: { p_shop_id: string }; Returns: Json }
      owner_set_refund_policy_v1: {
        Args: {
          p_allow_card_funded_cash: boolean
          p_allowed_conditions: string[]
          p_allowed_reasons: string[]
          p_blocked_reasons: string[]
          p_owner_approval_reasons: string[]
          p_repeat_refund_threshold: number
          p_require_return: boolean
          p_return_window_days: number
          p_shop_daily_cents: string
          p_shop_id: string
          p_worker_daily_cents: string
          p_worker_per_refund_cents: string
        }
        Returns: Json
      }
      owner_set_refund_policy_v2: {
        Args: {
          p_allow_card_funded_cash: boolean
          p_allowed_conditions: string[]
          p_allowed_reasons: string[]
          p_blocked_reasons: string[]
          p_card_rules_confirmed: boolean
          p_owner_approval_reasons: string[]
          p_repeat_refund_threshold: number
          p_require_return: boolean
          p_return_window_days: number
          p_shop_daily_cents: string
          p_shop_id: string
          p_worker_daily_cents: string
          p_worker_per_refund_cents: string
        }
        Returns: Json
      }
      owner_set_refund_worker_authority_v1: {
        Args: {
          p_daily_cents: string
          p_enabled: boolean
          p_per_refund_cents: string
          p_shop_id: string
          p_worker_user_id: string
        }
        Returns: Json
      }
      owner_shop_analytics_v1: {
        Args: {
          p_from_date: string
          p_granularity?: string
          p_shop_id: string
          p_to_date_exclusive: string
        }
        Returns: Json
      }
      owner_stock_summary: { Args: { p_shop_id: string }; Returns: Json }
      owner_unknown_cost_stock_v1: {
        Args: { p_shop_id: string }
        Returns: Json
      }
      purchase_receive: { Args: { p_envelope: Json }; Returns: Json }
      purchase_record: { Args: { p_envelope: Json }; Returns: Json }
      purchase_record_emergency: { Args: { p_envelope: Json }; Returns: Json }
      record_credit_repayment: { Args: { p_envelope: Json }; Returns: Json }
      record_digital_sale: { Args: { p_envelope: Json }; Returns: Json }
      record_legacy_credit_balance: {
        Args: {
          p_amount_cents: string
          p_customer_id: string
          p_cutover_due_on: string
          p_known_issued_on: string
          p_legacy_balance_id: string
          p_shop_id: string
        }
        Returns: Json
      }
      record_opening_cash_float: {
        Args: {
          p_amount_cents: string
          p_float_id: string
          p_shop_id: string
          p_shop_session_id: string
        }
        Returns: Json
      }
      recovery_claim_submit: { Args: { p_envelope: Json }; Returns: Json }
      refund_execution_tasks: { Args: { p_shop_id: string }; Returns: Json }
      register_customer: {
        Args: {
          p_customer_id: string
          p_id_number: string
          p_identity_inspected: boolean
          p_name: string
          p_phone: string
          p_shop_id: string
          p_surname: string
        }
        Returns: Json
      }
      register_device_actor: {
        Args: { p_device_id: string; p_shop_id: string }
        Returns: Json
      }
      rename_product: {
        Args: { p_name: string; p_product_id: string }
        Returns: {
          created_at: string
          created_by: string
          id: string
          is_active: boolean
          kind: Database["public"]["Enums"]["product_kind"]
          name: string
          pricing_mode: Database["public"]["Enums"]["pricing_mode"]
          shop_id: string
          unit_code: string
          updated_at: string
          updated_by: string
        }
        SetofOptions: {
          from: "*"
          to: "products"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      rename_supplier: {
        Args: { p_name: string; p_supplier_id: string }
        Returns: {
          created_at: string
          created_by: string
          id: string
          is_active: boolean
          name: string
          shop_id: string
          updated_at: string
          updated_by: string
        }
        SetofOptions: {
          from: "*"
          to: "suppliers"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      reserve_credit_sale_operation: {
        Args: {
          p_operation_type: string
          p_payload_version: number
          p_reservation_request_id: string
          p_shop_id: string
        }
        Returns: Json
      }
      resolution_acknowledge: { Args: { p_envelope: Json }; Returns: Json }
      resolution_verify: { Args: { p_envelope: Json }; Returns: Json }
      resolution_withdraw: { Args: { p_envelope: Json }; Returns: Json }
      resolve_credit_sale: {
        Args: { p_operation_id: string; p_shop_id: string }
        Returns: Json
      }
      resume_shop_trading: {
        Args: { p_expected_closing_attempt_seq: number; p_session_id: string }
        Returns: {
          business_date: string
          closed_at: string | null
          closed_by: string | null
          created_at: string
          id: string
          opened_at: string
          opened_by: string
          session_order_basis: string
          session_ordinal: number | null
          shop_id: string
          state: Database["public"]["Enums"]["shop_session_state"]
        }
        SetofOptions: {
          from: "*"
          to: "shop_sessions"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      reveal_customer_id_number: {
        Args: { p_context: string; p_customer_id: string; p_shop_id: string }
        Returns: Json
      }
      review_cash_variance: {
        Args: {
          p_cash_count_id: string
          p_closing_attempt_seq: number
          p_disposition: string
          p_expected_revision: number
          p_note: string
          p_review_command_id: string
          p_session_id: string
          p_shop_id: string
        }
        Returns: Json
      }
      review_evidence: {
        Args: {
          p_decision: string
          p_evidence_id: string
          p_reason_code: string
        }
        Returns: {
          decision: string
          evidence_id: string
          recorded_at: string
          review_seq: number
        }[]
      }
      revise_customer: {
        Args: {
          p_customer_id: string
          p_id_number?: string
          p_identity_inspected?: boolean
          p_name: string
          p_phone: string
          p_shop_id: string
          p_surname: string
        }
        Returns: Json
      }
      revoke_evidence: {
        Args: { p_evidence_id: string; p_reason_code: string }
        Returns: {
          evidence_id: string
          state: string
          transition_seq: number
        }[]
      }
      sale_effective_line_rows: {
        Args: never
        Returns: {
          line_id: string
          line_number: number
          line_total_cents: string
          pricing_mode: Database["public"]["Enums"]["pricing_mode"]
          product_id: string
          product_kind: Database["public"]["Enums"]["product_kind"]
          product_name: string
          product_price_id: string
          quantity_thousandths: string
          sale_id: string
          shop_id: string
          unit_code: string
          unit_price_cents: string
        }[]
      }
      sale_refund_attempt_report: { Args: { p_envelope: Json }; Returns: Json }
      sale_refund_attempt_start: { Args: { p_envelope: Json }; Returns: Json }
      sale_refund_authorize: { Args: { p_envelope: Json }; Returns: Json }
      sale_refund_cancel: { Args: { p_envelope: Json }; Returns: Json }
      sale_refund_finalize: { Args: { p_envelope: Json }; Returns: Json }
      search_worker_credit_customers: {
        Args: { p_search: string; p_shop_id: string }
        Returns: {
          customer_id: string
          name: string
          phone_e164: string
          surname: string
        }[]
      }
      set_cash_policy: {
        Args: {
          p_banking_weekdays: number[]
          p_petty_cash_target_cents: string
          p_policy_id: string
          p_shop_id: string
        }
        Returns: Json
      }
      set_credit_policy: {
        Args: {
          p_default_limit_cents: string
          p_request_id: string
          p_shop_id: string
        }
        Returns: Json
      }
      set_customer_credit_access: {
        Args: {
          p_credit_enabled: boolean
          p_customer_id: string
          p_expected_version: number
          p_limit_cents: string
          p_request_id: string
          p_shop_id: string
        }
        Returns: Json
      }
      set_customer_credit_limit: {
        Args: {
          p_customer_id: string
          p_limit_cents: string
          p_request_id: string
          p_shop_id: string
        }
        Returns: Json
      }
      set_digital_sale_policy: {
        Args: {
          p_ceiling_cents: string
          p_enabled: boolean
          p_expected_version: number
          p_shop_id: string
        }
        Returns: Json
      }
      set_product_active: {
        Args: { p_is_active: boolean; p_product_id: string }
        Returns: {
          created_at: string
          created_by: string
          id: string
          is_active: boolean
          kind: Database["public"]["Enums"]["product_kind"]
          name: string
          pricing_mode: Database["public"]["Enums"]["pricing_mode"]
          shop_id: string
          unit_code: string
          updated_at: string
          updated_by: string
        }
        SetofOptions: {
          from: "*"
          to: "products"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      set_product_low_stock_threshold: {
        Args: { p_product_id: string; p_shop_id: string; p_threshold: string }
        Returns: Json
      }
      set_product_price: {
        Args: {
          p_price_cents: number
          p_price_id: string
          p_product_id: string
        }
        Returns: {
          created_at: string
          created_by: string
          effective_from: string
          id: string
          price_cents: number
          product_id: string
          shop_id: string
          superseded_at: string | null
        }
        SetofOptions: {
          from: "*"
          to: "product_prices"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      set_supplier_active: {
        Args: { p_is_active: boolean; p_supplier_id: string }
        Returns: {
          created_at: string
          created_by: string
          id: string
          is_active: boolean
          name: string
          shop_id: string
          updated_at: string
          updated_by: string
        }
        SetofOptions: {
          from: "*"
          to: "suppliers"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      stock_count_submit: { Args: { p_envelope: Json }; Returns: Json }
      stock_reconciliation_decide: { Args: { p_envelope: Json }; Returns: Json }
      worker_closing_status_v1: {
        Args: { p_session_id: string }
        Returns: Json
      }
      worker_refund_policy_v1: { Args: { p_shop_id: string }; Returns: Json }
      worker_refund_request_status_v1: {
        Args: { p_shop_id: string }
        Returns: Json
      }
      worker_refund_return_window_v1: {
        Args: { p_sale_id: string; p_shop_id: string }
        Returns: Json
      }
      worker_register_customer: {
        Args: {
          p_customer_id: string
          p_id_number: string
          p_identity_inspected: boolean
          p_name: string
          p_phone: string
          p_shop_id: string
          p_surname: string
        }
        Returns: Json
      }
      worker_resolution_observations: {
        Args: {
          p_device_id: string
          p_operation_ids: string[]
          p_shop_id: string
        }
        Returns: Json
      }
      worker_sale_refund_preview_v1: {
        Args: { p_plan?: Json; p_sale_id: string; p_shop_id: string }
        Returns: Json
      }
      worker_sales_history_v1: {
        Args: {
          p_cursor?: Json
          p_filters?: Json
          p_limit?: number
          p_shop_id: string
        }
        Returns: Json
      }
      worker_sync_check_in: {
        Args: {
          p_app_version: string
          p_check_in_id: string
          p_device_id: string
          p_device_label: string
          p_pass_seq: number
          p_pending_count: number
          p_shop_id: string
        }
        Returns: Json
      }
      worker_sync_snapshot: {
        Args: {
          p_relevant_operation_ids?: string[]
          p_relevant_product_ids?: string[]
          p_relevant_session_ids?: string[]
          p_shop_id: string
        }
        Returns: Json
      }
      worker_sync_snapshot_v2: {
        Args: {
          p_relevant_operation_ids?: string[]
          p_relevant_product_ids?: string[]
          p_relevant_session_ids?: string[]
          p_shop_id: string
        }
        Returns: Json
      }
      worker_sync_snapshot_v3: {
        Args: {
          p_relevant_operation_ids?: string[]
          p_relevant_product_ids?: string[]
          p_relevant_session_ids?: string[]
          p_shop_id: string
        }
        Returns: Json
      }
      worker_undo_closing_v1: {
        Args: { p_expected_closing_attempt_seq: number; p_session_id: string }
        Returns: Json
      }
    }
    Enums: {
      pricing_mode: "fixed" | "entered_at_sale" | "not_for_sale"
      product_kind: "physical" | "digital_service"
      shop_role: "owner" | "worker"
      shop_session_state: "open" | "active" | "closing" | "closed"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      pricing_mode: ["fixed", "entered_at_sale", "not_for_sale"],
      product_kind: ["physical", "digital_service"],
      shop_role: ["owner", "worker"],
      shop_session_state: ["open", "active", "closing", "closed"],
    },
  },
} as const
