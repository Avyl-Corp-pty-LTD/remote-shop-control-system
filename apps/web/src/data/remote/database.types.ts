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
          banked_on: string
          expected_deposit_cents: number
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
          banked_on: string
          expected_deposit_cents: number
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
          banked_on?: string
          expected_deposit_cents?: number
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
          actor_user_id: string
          basis_cents: number
          basis_source: string
          closing_attempt_seq: number
          closing_state: Database["public"]["Enums"]["shop_session_state"]
          counted_cents: number
          expected_cents: number
          id: string
          movement_net_cents: number
          movement_watermark: number
          operation_id: string
          recorded_at: string
          shop_id: string
          shop_session_id: string
          supersedes_count_id: string | null
          variance_cents: number
        }
        Insert: {
          actor_user_id: string
          basis_cents: number
          basis_source: string
          closing_attempt_seq: number
          closing_state?: Database["public"]["Enums"]["shop_session_state"]
          counted_cents: number
          expected_cents: number
          id: string
          movement_net_cents: number
          movement_watermark: number
          operation_id: string
          recorded_at?: string
          shop_id: string
          shop_session_id: string
          supersedes_count_id?: string | null
          variance_cents: number
        }
        Update: {
          actor_user_id?: string
          basis_cents?: number
          basis_source?: string
          closing_attempt_seq?: number
          closing_state?: Database["public"]["Enums"]["shop_session_state"]
          counted_cents?: number
          expected_cents?: number
          id?: string
          movement_net_cents?: number
          movement_watermark?: number
          operation_id?: string
          recorded_at?: string
          shop_id?: string
          shop_session_id?: string
          supersedes_count_id?: string | null
          variance_cents?: number
        }
        Relationships: [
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
          sale_payment_id: string | null
          sale_payment_method: string | null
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
          sale_payment_id?: string | null
          sale_payment_method?: string | null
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
          sale_payment_id?: string | null
          sale_payment_method?: string | null
          shop_id?: string
          shop_session_id?: string
        }
        Relationships: [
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
          category_code: string
          description: string
          id: string
          operation_id: string
          payment_source: string
          purchase_id: string | null
          recorded_at: string
          shop_id: string
          shop_session_id: string
        }
        Insert: {
          actor_user_id: string
          amount_cents: number
          category_code: string
          description: string
          id: string
          operation_id: string
          payment_source: string
          purchase_id?: string | null
          recorded_at?: string
          shop_id: string
          shop_session_id: string
        }
        Update: {
          actor_user_id?: string
          amount_cents?: number
          category_code?: string
          description?: string
          id?: string
          operation_id?: string
          payment_source?: string
          purchase_id?: string | null
          recorded_at?: string
          shop_id?: string
          shop_session_id?: string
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
      inventory_movements: {
        Row: {
          actor_user_id: string
          conversion_line_id: string | null
          id: string
          movement_type: string
          opening_line_id: string | null
          operation_id: string
          product_id: string
          product_kind: Database["public"]["Enums"]["product_kind"]
          quantity_delta: number
          receipt_line_id: string | null
          recorded_at: string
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
          movement_type: string
          opening_line_id?: string | null
          operation_id: string
          product_id: string
          product_kind?: Database["public"]["Enums"]["product_kind"]
          quantity_delta: number
          receipt_line_id?: string | null
          recorded_at?: string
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
          movement_type?: string
          opening_line_id?: string | null
          operation_id?: string
          product_id?: string
          product_kind?: Database["public"]["Enums"]["product_kind"]
          quantity_delta?: number
          receipt_line_id?: string | null
          recorded_at?: string
          sale_line_id?: string | null
          shop_id?: string
          shop_session_id?: string
          unit_code?: string
          write_off_line_id?: string | null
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
            referencedRelation: "sale_line_read_view"
            referencedColumns: ["shop_id", "line_id"]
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
          device_id: string
          envelope_version: number
          hash_version: number
          local_sequence: number
          operation_id: string
          operation_type: string
          payload_version: number
          processed_at: string | null
          received_at: string
          result_code: string | null
          result_metadata: Json
          semantic_hash: string
          shop_id: string
          shop_session_id: string
          state: string
          timezone: string
        }
        Insert: {
          actor_role: Database["public"]["Enums"]["shop_role"]
          actor_user_id: string
          client_app_version?: string | null
          client_created_at: string
          device_id: string
          envelope_version: number
          hash_version: number
          local_sequence: number
          operation_id: string
          operation_type: string
          payload_version: number
          processed_at?: string | null
          received_at?: string
          result_code?: string | null
          result_metadata?: Json
          semantic_hash: string
          shop_id: string
          shop_session_id: string
          state: string
          timezone: string
        }
        Update: {
          actor_role?: Database["public"]["Enums"]["shop_role"]
          actor_user_id?: string
          client_app_version?: string | null
          client_created_at?: string
          device_id?: string
          envelope_version?: number
          hash_version?: number
          local_sequence?: number
          operation_id?: string
          operation_type?: string
          payload_version?: number
          processed_at?: string | null
          received_at?: string
          result_code?: string | null
          result_metadata?: Json
          semantic_hash?: string
          shop_id?: string
          shop_session_id?: string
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
            referencedRelation: "shops"
            referencedColumns: ["id"]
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
            referencedRelation: "shops"
            referencedColumns: ["id"]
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
          shop_id?: string
          state?: Database["public"]["Enums"]["shop_session_state"]
        }
        Relationships: [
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
          identity_verified: boolean | null
          name: string | null
          phone_e164: string | null
          shop_id: string | null
          surname: string | null
          verified_at: string | null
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
            referencedRelation: "sale_line_read_view"
            referencedColumns: ["shop_id", "line_id"]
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
        Insert: {
          line_id?: string | null
          line_number?: number | null
          line_total_cents?: never
          pricing_mode?: Database["public"]["Enums"]["pricing_mode"] | null
          product_id?: string | null
          product_kind?: Database["public"]["Enums"]["product_kind"] | null
          product_name?: string | null
          product_price_id?: string | null
          quantity_thousandths?: never
          sale_id?: string | null
          shop_id?: string | null
          unit_code?: string | null
          unit_price_cents?: never
        }
        Update: {
          line_id?: string | null
          line_number?: number | null
          line_total_cents?: never
          pricing_mode?: Database["public"]["Enums"]["pricing_mode"] | null
          product_id?: string | null
          product_kind?: Database["public"]["Enums"]["product_kind"] | null
          product_name?: string | null
          product_price_id?: string | null
          quantity_thousandths?: never
          sale_id?: string | null
          shop_id?: string | null
          unit_code?: string | null
          unit_price_cents?: never
        }
        Relationships: [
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
      expense_record: { Args: { p_envelope: Json }; Returns: Json }
      get_credit_repayment_detail: {
        Args: { p_repayment_id: string; p_shop_id: string }
        Returns: Json
      }
      get_customer_credit_position: {
        Args: { p_customer_id: string; p_shop_id: string }
        Returns: Json
      }
      inventory_convert: { Args: { p_envelope: Json }; Returns: Json }
      inventory_opening_balance: { Args: { p_envelope: Json }; Returns: Json }
      inventory_write_off: { Args: { p_envelope: Json }; Returns: Json }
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
      purchase_receive: { Args: { p_envelope: Json }; Returns: Json }
      purchase_record: { Args: { p_envelope: Json }; Returns: Json }
      purchase_record_emergency: { Args: { p_envelope: Json }; Returns: Json }
      record_credit_repayment: { Args: { p_envelope: Json }; Returns: Json }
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
      resume_shop_trading: {
        Args: { p_session_id: string }
        Returns: {
          business_date: string
          closed_at: string | null
          closed_by: string | null
          created_at: string
          id: string
          opened_at: string
          opened_by: string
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
      set_customer_credit_limit: {
        Args: {
          p_customer_id: string
          p_limit_cents: string
          p_request_id: string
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
      worker_sync_snapshot: {
        Args: {
          p_relevant_operation_ids?: string[]
          p_relevant_product_ids?: string[]
          p_relevant_session_ids?: string[]
          p_shop_id: string
        }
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
